import type { AiAgent } from "@ether/shared";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useId, useRef } from "react";
import { cx } from "../../lib/cx";
import { GlobeIcon, PlaySolidIcon, PlusIcon } from "../../lib/icons";
import ui from "../../lib/ui.module.css";
import { AgentMenu } from "./AgentMenu";
import styles from "./workspace.module.css";

export interface BottomBarProps {
  readonly agent: AiAgent;
  readonly onAgentChange: (agent: AiAgent) => void;
  readonly web: boolean;
  readonly onWebChange: (web: boolean) => void;
  readonly canUpload: boolean;
  readonly onUploadBlocked: () => void;
  readonly onFile: (file: File) => void;
  readonly generating: boolean;
  /** Dimmed when the current role/tool cannot generate; still focusable so activation can explain why. */
  readonly generateAvailable: boolean;
  /** Why Generate is unavailable (a viewer, an unsupported tool). Shown as a tooltip and announced. */
  readonly generateDisabledReason?: string | undefined;
  readonly onGenerate: () => void;
  /** Pressing the button while `generating` cancels the request. */
  readonly onCancel: () => void;
}

export function BottomBar(props: BottomBarProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const reasonId = useId();
  const reason = props.generating || props.generateAvailable ? undefined : props.generateDisabledReason;

  // aria-disabled (not `disabled`) keeps the button focusable, so keyboard users reach the tooltip too.
  const generateButton = (
    <button
      type="button"
      className={cx(ui["btnPrimary"], props.generating && ui["loading"], !props.generating && !props.generateAvailable && ui["unavailable"])}
      aria-disabled={!props.generating && !props.generateAvailable ? true : undefined}
      aria-busy={props.generating}
      aria-describedby={reason === undefined ? undefined : reasonId}
      onClick={() => (props.generating ? props.onCancel() : props.onGenerate())}
    >
      <PlaySolidIcon />
      <span>{props.generating ? "Cancel" : "Generate"}</span>
    </button>
  );

  return (
    <div className={styles["workspaceBottomBar"]}>
      <div className={styles["workspaceBottomLeft"]}>
        <input
          ref={fileInput}
          type="file"
          className={styles["hiddenInput"]}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) props.onFile(file);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          className={ui["btnCircleAdd"]}
          title="Upload to the Public Workspace"
          aria-label="Upload a file to the Public Workspace"
          onClick={() => (props.canUpload ? fileInput.current?.click() : props.onUploadBlocked())}
        >
          <PlusIcon />
        </button>

        <AgentMenu agent={props.agent} onChange={props.onAgentChange} />

        <button
          type="button"
          className={cx(ui["dropdownPill"], props.web && ui["active"])}
          aria-pressed={props.web}
          onClick={() => props.onWebChange(!props.web)}
        >
          <span className={cx(ui["badgeDot"], ui["green"], styles["webDot"])} aria-hidden="true" />
          <GlobeIcon />
          <span>Web Access</span>
        </button>
      </div>

      {reason === undefined ? (
        generateButton
      ) : (
        <Tooltip.Provider delayDuration={150}>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>{generateButton}</Tooltip.Trigger>
            <Tooltip.Content className={styles["tooltip"]} side="top" sideOffset={8}>
              {reason}
            </Tooltip.Content>
          </Tooltip.Root>
          <span id={reasonId} className={ui["srOnly"]}>
            {reason}
          </span>
        </Tooltip.Provider>
      )}
      <span role="status" className={ui["srOnly"]}>
        {props.generating ? "Generating" : ""}
      </span>
    </div>
  );
}
