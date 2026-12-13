import { MAX_UPLOAD_BYTES, type AiAgent } from "@ether/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../lib/client/context";
import type { CurrentUser, UiTool, WorkspaceAccess } from "../../lib/contracts";
import { describeError, errorText } from "../../lib/errors";
import { formatBytes } from "../../lib/format";
import { markdownToDoc } from "../../lib/markdown";
import { orgSettingsPath } from "../../lib/paths";
import { DialogContainerProvider } from "../../lib/runtime";
import { showToast } from "../../lib/toast";
import { AiErrorNotice } from "../ai/AiErrorNotice";
import { AiPreview } from "../ai/AiPreview";
import { AiProvider, useAiConsent } from "../ai/AiProvider";
import { SettingsDialog } from "../ai/SettingsDialog";
import { UsageBadge } from "../ai/UsageBadge";
import { composePrompt } from "../ai/prompt";
import { useGenerate } from "../ai/useGenerate";
import { HistoryPanel } from "../history/HistoryPanel";
import { authzContext, capabilitiesFor } from "./access";
import { BottomBar } from "./BottomBar";
import { Canvas } from "./Canvas";
import type { EditorHandle } from "./editor/handle";
import { useCollab } from "./editor/useCollab";
import { agentOption, agentRoute, doneMessage, generateGate, toAiTool, toolOption } from "./tools";
import { ToolPills } from "./ToolPills";
import styles from "./workspace.module.css";

export interface WorkspacePageProps {
  readonly access: WorkspaceAccess;
  readonly user: CurrentUser;
  /** The shell topbar's search text; filters the history list. */
  readonly searchQuery?: string;
  readonly onClearSearch?: () => void;
  /** The shell's Settings trigger drives this. */
  readonly settingsOpen: boolean;
  readonly onSettingsOpenChange: (open: boolean) => void;
  /** Role changed while connected: refetch /api/me (resolves when done) so fresh access is passed back in. */
  readonly refreshAccess?: () => Promise<void>;
}

export function WorkspacePage(props: WorkspacePageProps) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  return (
    <DialogContainerProvider value={card}>
      <AiProvider>
        <div className={styles["workspaceLayout"]}>
          <main className={styles["workspaceCard"]} ref={setCard}>
            <WorkspaceCard {...props} />
          </main>
          <HistoryPanelContainer {...props} />
        </div>
      </AiProvider>
    </DialogContainerProvider>
  );
}

function HistoryPanelContainer({ access, searchQuery, onClearSearch }: WorkspacePageProps) {
  return (
    <HistoryPanel
      workspaceId={access.workspaceId}
      role={access.role}
      authz={authzContext(access)}
      {...(searchQuery === undefined ? {} : { query: searchQuery })}
      {...(onClearSearch === undefined ? {} : { onClearQuery: onClearSearch })}
    />
  );
}

function WorkspaceCard({ access, user, settingsOpen, onSettingsOpenChange, refreshAccess }: WorkspacePageProps) {
  const api = useApi();
  const caps = capabilitiesFor(access);
  const { requestConsent } = useAiConsent();
  const generate = useGenerate();

  const [tool, setTool] = useState<UiTool>("write");
  const [agent, setAgent] = useState<AiAgent>("default");
  const [web, setWeb] = useState(false);
  const editorRef = useRef<EditorHandle | null>(null);
  const onReady = useCallback((handle: EditorHandle | null) => {
    editorRef.current = handle;
  }, []);
  const noRefresh = useCallback(() => Promise.resolve(), []);

  const collab = useCollab(access.workspaceId, caps.canConnect, refreshAccess ?? noRefresh);
  const generating = generate.status === "streaming";
  const aiTool = toAiTool(tool);
  // The server saying "AI is off here" (disabled, or blocked in this region) outlasts the request that learned it.
  const [aiUnavailable, setAiUnavailable] = useState<string | null>(null);
  useEffect(() => setAiUnavailable(null), [access.workspaceId]);
  useEffect(() => {
    if (generate.status === "error" && generate.error?.kind === "ai-disabled") setAiUnavailable(generate.error.message);
  }, [generate.status, generate.error]);
  const gate = generateGate(caps.canRunAi, tool, aiUnavailable);

  const onToolChange = (next: UiTool): void => {
    setTool(next);
    showToast(`Switched mode to ${toolOption(next).label}`);
  };

  const onGenerate = async (): Promise<void> => {
    if (!gate.available || aiTool === null) {
      showToast(gate.reason ?? "Generate isn't available");
      return;
    }
    const editor = editorRef.current;
    if (editor === null) {
      showToast("The editor is still loading");
      return;
    }
    // Read before any dialog opens: the prompt is the selection, or else the document.
    const composed = composePrompt({ selection: editor.getSelectionText(), document: editor.getDocumentText() });
    if (!composed.ok) {
      showToast("Write a prompt on the canvas, or select text to use");
      return;
    }
    if (!(await requestConsent())) return;
    if (composed.truncated) showToast("Your text was long, so only part of it was sent");
    showToast(`Generating draft via ${agentOption(agent).label}...`);

    const outcome = await generate.start({ workspaceId: access.workspaceId, tool: aiTool, agent, prompt: composed.prompt, web });
    // Cancelled: onCancel already said so. Error: the notice below says why. Busy: a run is already going.
    if (outcome.status !== "done") return;

    // The only way model text reaches the document: converted through the allowlist, then inserted once.
    const blocks = markdownToDoc(outcome.text);
    if (blocks.length === 0) {
      showToast("The AI didn't return any text");
      return;
    }
    const inserted =
      editorRef.current?.insertAiBlock({
        blocks,
        requestedBy: user.name,
        route: agentRoute(outcome.route, agent),
        createdAt: Math.floor(Date.now() / 1000),
      }) ?? false;
    showToast(inserted ? doneMessage(aiTool) : "Couldn't add the draft to the document");
  };

  const onCancel = (): void => {
    generate.cancel();
    showToast("Generation cancelled");
  };

  const onFile = (file: File): void => {
    if (access.orgId === null) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast(`That file is too large (max ${formatBytes(MAX_UPLOAD_BYTES)})`);
      return;
    }
    api.uploadToPublicWorkspace(access.orgId, file).then(
      () => showToast(`Uploaded ${file.name} to the Public Workspace`),
      (err: unknown) => showToast(errorText(describeError(err))),
    );
  };

  const onUploadBlocked = (): void => {
    showToast(
      access.scope === "personal"
        ? "Uploads go to an organisation's Public Workspace"
        : "Your role can't upload to the Public Workspace",
    );
  };

  return (
    <>
      <div className={styles["workspaceHeader"]}>
        <UsageBadge kind="generations" />
        <h1 className={styles["workspaceTitle"]}>What would you like to create?</h1>
        <p className={styles["workspaceSubtitle"]}>Draft, generate, plan — all in one workspace.</p>
      </div>

      <ToolPills tool={tool} onChange={onToolChange} />

      <Canvas
        collab={collab}
        user={user}
        editable={caps.canEdit}
        placeholder={toolOption(tool).placeholder}
        onReady={onReady}
      />

      {generate.status === "streaming" && <AiPreview text={generate.preview} requestedBy={user.name} />}

      {generate.status === "error" && generate.error !== null && (
        <AiErrorNotice
          error={generate.error}
          onDismiss={generate.reset}
          addKeyHref={caps.canManageAiKey && access.orgId !== null ? orgSettingsPath(access.orgId) : undefined}
        />
      )}

      <BottomBar
        agent={agent}
        onAgentChange={(next) => {
          setAgent(next);
          showToast(`Active agent: ${agentOption(next).label}`);
        }}
        web={web}
        onWebChange={(next) => {
          setWeb(next);
          showToast(next ? "Web Access enabled" : "Web Access disabled");
        }}
        canUpload={caps.canUpload}
        onUploadBlocked={onUploadBlocked}
        onFile={onFile}
        generating={generating}
        generateAvailable={gate.available}
        generateDisabledReason={gate.reason}
        onGenerate={() => void onGenerate()}
        onCancel={onCancel}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={onSettingsOpenChange}
        orgId={access.orgId}
        canManageKey={caps.canManageAiKey}
      />
    </>
  );
}
