import { AI_MODEL_FAMILIES } from "@ether/shared";
import { useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { useMe } from "../lib/queries";
import { ToastHost } from "../lib/toast-host";
import { Ico, ModelGlyph, type IcoName } from "./Ico";
import { initials } from "./bits";

const TITLES: ReadonlyArray<readonly [RegExp, string, string]> = [
  [/^\/app\/?$/, "Home", "Your workspace overview"],
  [/^\/app\/orgs/, "Organisations", "Teams, roles and passkeys"],
  [/^\/app\/o\/[^/]+\/settings/, "Organisation settings", "Members, passkeys and AI key"],
  [/^\/app\/o\/|^\/app\/p\//, "Workspace", "Write together, with history and AI"],
  [/^\/app\/projects/, "Projects", "Your personal and team workspaces"],
  [/^\/app\/files/, "Files", "Files shared across your organisations"],
  [/^\/app\/ai/, "Integrated AI", "Chat with the models in Ether"],
];

function titleFor(path: string): readonly [string, string] {
  for (const [re, t, s] of TITLES) if (re.test(path)) return [t, s];
  return ["Ether", ""];
}

function Item({ to, icon, label, end, onNavigate }: { to: string; icon: IcoName; label: string; end?: boolean; onNavigate: () => void }) {
  return (
    <NavLink to={to} end={end} className="ap-nav" onClick={onNavigate}>
      <Ico n={icon} />
      {label}
    </NavLink>
  );
}

export function Shell() {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const me = useMe();
  const api = useApi();
  const { pathname } = useLocation();
  const [title, sub] = titleFor(pathname);
  const close = (): void => setOpen(false);
  const name = me.data?.user.name ?? "";
  const roleLabel = me.data?.memberships.find((m) => m.role === "admin") ? "Admin" : me.data?.memberships[0]?.role ?? "Member";

  const signOut = async (): Promise<void> => {
    try {
      await api.logout();
    } finally {
      window.location.assign("/login/");
    }
  };

  return (
    <div className="ap">
      <aside className="ap-side" data-open={open} aria-label="Sidebar">
        <a className="ui-brand" href="/" aria-label="Ether home">
          <span className="ui-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M6 6l12 12M18 6 6 18" /></svg>
          </span>
          <span className="ui-word"><b>ETHER</b></span>
        </a>
        <nav aria-label="Main">
          <Item to="/app" end icon="home" label="Home" onNavigate={close} />
          <Item to="/app/orgs" icon="org" label="Organisations" onNavigate={close} />
          <Item to="/app/projects" icon="proj" label="Projects" onNavigate={close} />
          <Item to="/app/files" icon="files" label="Files" onNavigate={close} />
          <div className="ap-label">Integrated AI</div>
          {AI_MODEL_FAMILIES.map((m) => (
            <NavLink key={m.id} to={`/app/ai/${m.id}`} className="ap-nav" onClick={close}>
              <span style={{ width: 21, height: 21, display: "grid", placeItems: "center" }}><ModelGlyph model={m.id} /></span>
              {m.name}
              <span className={m.available ? "tag live" : "tag"}>{m.available ? "Live" : "Soon"}</span>
            </NavLink>
          ))}
        </nav>
        <div className="ap-spacer" />
        {menu ? (
          <div className="ap-menu" role="menu">
            <button type="button" role="menuitem" onClick={() => void signOut()}>
              <Ico n="logout" /> Sign out
            </button>
          </div>
        ) : null}
        <button type="button" className="ap-user" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)}>
          <span className="ap-avatar" aria-hidden="true">
            {me.data?.user.picture ? <img src={me.data.user.picture} alt="" referrerPolicy="no-referrer" /> : initials(name)}
          </span>
          <span className="who">
            <strong>{name || "Signed in"}</strong>
            <span>{roleLabel}</span>
          </span>
        </button>
      </aside>
      {open ? <div className="ap-scrim" onClick={close} aria-hidden="true" /> : null}

      <div className="ap-main">
        <header className="ap-top">
          <button type="button" className="ui-icon-btn ap-menu-btn" aria-label="Open menu" onClick={() => setOpen(true)}>
            <Ico n="menu" />
          </button>
          <div className="titles">
            <h1>{title}</h1>
            {sub ? <p>{sub}</p> : null}
          </div>
        </header>
        <main className="ap-view" key={pathname.split("/").slice(0, 3).join("/")}>
          <Outlet />
        </main>
      </div>
      <ToastHost />
    </div>
  );
}
