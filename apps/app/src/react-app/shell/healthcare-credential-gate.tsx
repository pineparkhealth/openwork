/** @jsxImportSource react */
import {
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";

import type { HealthcareCredentialStatus } from "@openwork/types/desktop-ipc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageTitlebarRegion } from "@/components/page";

type HealthcareCredentialGateProps = {
  children: ReactNode;
};

type HealthcareCredentialSnapshot = {
  status: HealthcareCredentialStatus | null;
  error: string | null;
};

let credentialSnapshot: HealthcareCredentialSnapshot = {
  status: null,
  error: null,
};
let credentialLoad: Promise<void> | null = null;
const credentialListeners = new Set<() => void>();

function updateCredentialSnapshot(next: HealthcareCredentialSnapshot) {
  credentialSnapshot = next;
  for (const listener of credentialListeners) listener();
}

function loadCredentialStatus() {
  if (credentialLoad) return credentialLoad;
  credentialLoad = window.__OPENWORK_ELECTRON__?.invokeDesktop
    ? window.__OPENWORK_ELECTRON__
        .invokeDesktop("healthcareCredentialStatus")
        .then((status) => updateCredentialSnapshot({ status, error: null }))
        .catch((cause) =>
          updateCredentialSnapshot({
            status: null,
            error:
              cause instanceof Error
                ? cause.message
                : "Secure key storage is unavailable.",
          }),
        )
    : Promise.resolve().then(() =>
        updateCredentialSnapshot({
          status: null,
          error: "Secure key storage is unavailable.",
        }),
      );
  return credentialLoad;
}

function subscribeToCredentialStatus(listener: () => void) {
  credentialListeners.add(listener);
  void loadCredentialStatus();
  return () => credentialListeners.delete(listener);
}

function readCredentialSnapshot() {
  return credentialSnapshot;
}

export function HealthcareCredentialGate({
  children,
}: HealthcareCredentialGateProps) {
  const snapshot = useSyncExternalStore(
    subscribeToCredentialStatus,
    readCredentialSnapshot,
    readCredentialSnapshot,
  );
  const { status } = snapshot;
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async (storage: "keychain" | "session") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next =
        storage === "keychain"
          ? await window.__OPENWORK_ELECTRON__?.invokeDesktop?.(
              "healthcareCredentialSave",
              { key },
            )
          : await window.__OPENWORK_ELECTRON__?.invokeDesktop?.(
              "healthcareCredentialUseForSession",
              { key },
            );
      if (!next?.configured)
        throw new Error("The OpenAI project key was not saved.");
      setKey("");
      updateCredentialSnapshot({ status: next, error: null });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The OpenAI project key was not saved.",
      );
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void connect("keychain");
  };

  if (status?.configured) return children;

  const visibleError = error ?? snapshot.error ?? status?.error;
  return (
    <div
      className="min-h-dvh bg-background text-foreground"
      data-testid="healthcare-credential-gate"
    >
      <PageTitlebarRegion />
      <main className="flex min-h-dvh items-center justify-center px-6 py-16">
        <section className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-7 items-center justify-center rounded-lg bg-foreground text-sm font-semibold text-background"
            >
              P
            </span>
            <span className="font-semibold">Pine Park Health</span>
          </div>
          <h1 className="mb-6 text-xl font-semibold tracking-tight">
            Connect OpenAI
          </h1>
          <div className="mb-6 flex h-11 items-center justify-between border-y border-border text-sm">
            <span>OpenAI project</span>
            <span className="text-muted-foreground">Not connected</span>
          </div>
          <form className="space-y-4" onSubmit={submit}>
            <label className="block space-y-2 text-sm font-medium">
              <span>Project API key</span>
              <Input
                autoComplete="off"
                autoFocus
                disabled={busy || status === null}
                name="openai-project-key"
                onChange={(event) => setKey(event.currentTarget.value)}
                placeholder="sk-proj-…"
                spellCheck={false}
                type="password"
                value={key}
              />
            </label>
            {visibleError ? (
              <p className="text-sm text-destructive" role="alert">
                {visibleError}
              </p>
            ) : null}
            <Button
              className="w-full"
              disabled={busy || status === null || !key.trim()}
              type="submit"
            >
              {busy ? "Saving…" : "Save and continue"}
            </Button>
            <Button
              className="w-full"
              disabled={busy || status === null || !key.trim()}
              onClick={() => void connect("session")}
              type="button"
              variant="outline"
            >
              Use for this session
            </Button>
          </form>
          <p className="mt-4 text-xs text-muted-foreground">
            Session-only keys are cleared when the app quits.
          </p>
        </section>
      </main>
    </div>
  );
}
