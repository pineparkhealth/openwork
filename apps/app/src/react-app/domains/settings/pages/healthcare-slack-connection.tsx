/** @jsxImportSource react */
import {
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";

import type { HealthcareSlackStatus } from "@openwork/types/desktop-ipc";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const EMPTY_STATUS: HealthcareSlackStatus = {
  configured: false,
  workspaceId: null,
  workspaceName: null,
  botUserId: null,
  botUserName: null,
  tokenSuffix: null,
  verifiedAt: null,
  error: null,
};

type SlackConnectionSnapshot = {
  status: HealthcareSlackStatus | null;
  error: string | null;
};

let connectionSnapshot: SlackConnectionSnapshot = {
  status: null,
  error: null,
};
let connectionLoad: Promise<void> | null = null;
const connectionListeners = new Set<() => void>();

function updateConnectionSnapshot(next: SlackConnectionSnapshot) {
  connectionSnapshot = next;
  for (const listener of connectionListeners) listener();
}

function loadConnectionStatus() {
  if (connectionLoad) return connectionLoad;
  connectionLoad = window.__OPENWORK_ELECTRON__?.invokeDesktop
    ? window.__OPENWORK_ELECTRON__
        .invokeDesktop("healthcareSlackStatus")
        .then((status) =>
          updateConnectionSnapshot({ status, error: null }),
        )
        .catch((cause) =>
          updateConnectionSnapshot({
            status: EMPTY_STATUS,
            error:
              cause instanceof Error
                ? cause.message
                : "The Slack connection could not be checked.",
          }),
        )
    : Promise.resolve().then(() =>
        updateConnectionSnapshot({
          status: EMPTY_STATUS,
          error: "The Slack connection could not be checked.",
        }),
      );
  return connectionLoad;
}

function subscribeToConnection(listener: () => void) {
  connectionListeners.add(listener);
  void loadConnectionStatus();
  return () => connectionListeners.delete(listener);
}

function readConnectionSnapshot() {
  return connectionSnapshot;
}

function statusLabel(status: HealthcareSlackStatus | null) {
  if (!status) return "Checking…";
  if (status.configured) return status.workspaceName ?? "Connected";
  return "Not connected";
}

export function HealthcareSlackConnection() {
  const [open, setOpen] = useState(false);
  const snapshot = useSyncExternalStore(
    subscribeToConnection,
    readConnectionSnapshot,
    readConnectionSnapshot,
  );
  const { status } = snapshot;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.__OPENWORK_ELECTRON__?.invokeDesktop?.(
        "healthcareSlackConnect",
        { token },
      );
      if (!next?.configured)
        throw new Error("The Slack connection was not saved.");
      updateConnectionSnapshot({ status: next, error: null });
      setToken("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The Slack connection was not saved.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        className="flex items-center gap-3 rounded-2xl border border-dls-border bg-dls-surface p-4 text-left transition-colors hover:bg-dls-hover"
        onClick={() => setOpen(true)}
        type="button"
      >
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-hover">
          <img alt="" className="size-4" src="./ext-slack.svg" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-dls-text">Slack</div>
          <div className="truncate text-[11px] text-dls-secondary">
            {statusLabel(status)}
          </div>
        </div>
        <span className="text-[11px] text-dls-secondary">
          {status?.configured ? "Connected" : "Connect"}
        </span>
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader className="flex-row items-center gap-3">
            <img alt="" className="size-5" src="./ext-slack.svg" />
            <DialogTitle>
              {status?.configured ? "Slack connection" : "Connect Slack"}
            </DialogTitle>
          </DialogHeader>

          {status?.configured ? (
            <div className="divide-y divide-border border-y border-border text-sm">
              <div className="flex h-11 items-center justify-between gap-4">
                <span>Workspace</span>
                <span className="truncate text-muted-foreground">
                  {status.workspaceName}
                </span>
              </div>
              <div className="flex h-11 items-center justify-between gap-4">
                <span>Bot</span>
                <span className="truncate text-muted-foreground">
                  {status.botUserName}
                </span>
              </div>
              <div className="flex h-11 items-center justify-between gap-4">
                <span>Credential</span>
                <span className="text-muted-foreground">
                  Saved · ••••{status.tokenSuffix}
                </span>
              </div>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={connect}>
              <div className="divide-y divide-border border-y border-border text-sm">
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Access</span>
                  <span className="text-muted-foreground">
                    Invited channels only
                  </span>
                </div>
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Storage</span>
                  <span className="text-muted-foreground">macOS Keychain</span>
                </div>
              </div>
              <label className="block space-y-2 text-sm font-medium">
                <span>Bot token</span>
                <Input
                  autoComplete="off"
                  autoFocus
                  disabled={busy}
                  name="slack-bot-token"
                  onChange={(event) => setToken(event.currentTarget.value)}
                  placeholder="xoxb-…"
                  spellCheck={false}
                  type="password"
                  value={token}
                />
              </label>
              {error ?? snapshot.error ?? status?.error ? (
                <p className="text-sm text-destructive" role="alert">
                  {error ?? snapshot.error ?? status?.error}
                </p>
              ) : null}
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>
                  Cancel
                </DialogClose>
                <Button disabled={busy || !token.trim()} type="submit">
                  {busy ? "Connecting…" : "Connect Slack"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

