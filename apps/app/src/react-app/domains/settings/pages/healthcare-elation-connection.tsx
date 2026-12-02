/** @jsxImportSource react */
import {
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";

import type { HealthcareElationStatus } from "@openwork/types/desktop-ipc";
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const EMPTY_STATUS: HealthcareElationStatus = {
  configured: false,
  environment: null,
  clientIdSuffix: null,
  verifiedAt: null,
  error: null,
};
const ENVIRONMENT_OPTIONS = [
  { label: "Sandbox", value: "sandbox" },
  { label: "Production", value: "production" },
] as const;

type ConnectionSnapshot = {
  status: HealthcareElationStatus | null;
  error: string | null;
};

let connectionSnapshot: ConnectionSnapshot = { status: null, error: null };
let connectionLoad: Promise<void> | null = null;
const connectionListeners = new Set<() => void>();

function updateConnectionSnapshot(next: ConnectionSnapshot) {
  connectionSnapshot = next;
  for (const listener of connectionListeners) listener();
}

function loadConnectionStatus() {
  if (connectionLoad) return connectionLoad;
  connectionLoad = window.__OPENWORK_ELECTRON__?.invokeDesktop
    ? window.__OPENWORK_ELECTRON__
        .invokeDesktop("healthcareElationStatus")
        .then((status) => updateConnectionSnapshot({ status, error: null }))
        .catch((cause) =>
          updateConnectionSnapshot({
            status: EMPTY_STATUS,
            error:
              cause instanceof Error
                ? cause.message
                : "The Elation connection could not be checked.",
          }),
        )
    : Promise.resolve().then(() =>
        updateConnectionSnapshot({
          status: EMPTY_STATUS,
          error: "The Elation connection could not be checked.",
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

function environmentLabel(environment: HealthcareElationStatus["environment"]) {
  return environment === "production" ? "Production" : "Sandbox";
}

function statusLabel(status: HealthcareElationStatus | null) {
  if (!status) return "Checking…";
  if (!status.configured) return "Not connected";
  return `${environmentLabel(status.environment)}, read only`;
}

export function HealthcareElationConnection() {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const snapshot = useSyncExternalStore(
    subscribeToConnection,
    readConnectionSnapshot,
    readConnectionSnapshot,
  );
  const { status } = snapshot;
  const [environment, setEnvironment] = useState<"sandbox" | "production">("sandbox");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showForm = !status?.configured || editing;

  const connect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.__OPENWORK_ELECTRON__?.invokeDesktop?.(
        "healthcareElationConnect",
        { environment, clientId, clientSecret },
      );
      if (!next?.configured) throw new Error("The Elation connection was not saved.");
      updateConnectionSnapshot({ status: next, error: null });
      setClientId("");
      setClientSecret("");
      setEditing(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The Elation connection was not saved.",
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
          <img alt="" className="size-4" src="./ext-elation.svg" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-dls-text">Elation</div>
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
            <img alt="" className="size-5" src="./ext-elation.svg" />
            <DialogTitle>
              {status?.configured ? "Elation connection" : "Connect Elation"}
            </DialogTitle>
          </DialogHeader>

          {showForm ? (
            <form className="space-y-4" onSubmit={connect}>
              <div className="divide-y divide-border border-y border-border text-sm">
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Access</span>
                  <span className="text-muted-foreground">Read only</span>
                </div>
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Storage</span>
                  <span className="text-muted-foreground">macOS Keychain</span>
                </div>
              </div>
              <label className="flex items-center justify-between gap-4 text-sm font-medium">
                <span>Environment</span>
                <Select
                  disabled={busy}
                  items={ENVIRONMENT_OPTIONS}
                  onValueChange={(value) => {
                    if (value === "sandbox" || value === "production") setEnvironment(value);
                  }}
                  value={environment}
                >
                  <SelectTrigger aria-label="Elation environment" className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {ENVIRONMENT_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </label>
              <label className="block space-y-2 text-sm font-medium">
                <span>Client ID</span>
                <Input
                  autoComplete="off"
                  autoFocus
                  disabled={busy}
                  name="elation-client-id"
                  onChange={(event) => setClientId(event.currentTarget.value)}
                  spellCheck={false}
                  value={clientId}
                />
              </label>
              <label className="block space-y-2 text-sm font-medium">
                <span>Client secret</span>
                <Input
                  autoComplete="off"
                  disabled={busy}
                  name="elation-client-secret"
                  onChange={(event) => setClientSecret(event.currentTarget.value)}
                  spellCheck={false}
                  type="password"
                  value={clientSecret}
                />
              </label>
              {environment === "production" ? (
                <p className="text-sm text-muted-foreground">
                  Production chart data requires an approved BAA-covered model project.
                </p>
              ) : null}
              {error ?? snapshot.error ?? status?.error ? (
                <p className="text-sm text-destructive" role="alert">
                  {error ?? snapshot.error ?? status?.error}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setOpen(false);
                  }}
                  type="button"
                  variant="outline"
                >
                  Cancel
                </Button>
                <Button
                  disabled={busy || !clientId.trim() || !clientSecret.trim()}
                  type="submit"
                >
                  {busy ? "Connecting…" : "Connect Elation"}
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <>
              <div className="divide-y divide-border border-y border-border text-sm">
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Environment</span>
                  <span className="text-muted-foreground">
                    {environmentLabel(status.environment)}
                  </span>
                </div>
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Access</span>
                  <span className="text-muted-foreground">Read only</span>
                </div>
                <div className="flex h-11 items-center justify-between gap-4">
                  <span>Credential</span>
                  <span className="text-muted-foreground">
                    Saved · ••••{status.clientIdSuffix}
                  </span>
                </div>
              </div>
              <DialogFooter>
                <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
                <Button onClick={() => setEditing(true)}>Replace credentials</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
