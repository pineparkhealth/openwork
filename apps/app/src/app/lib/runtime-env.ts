declare global {
  interface Window {
    __OPENWORK_LOCAL_HEALTHCARE__?: boolean;
  }
}

export function isLocalHealthcareProfile() {
  return typeof window !== "undefined" && window.__OPENWORK_LOCAL_HEALTHCARE__ === true;
}

export function isElectronRuntime() {
  return typeof window !== "undefined" && (window as Window).__OPENWORK_ELECTRON__ != null;
}

export function isDesktopRuntime() {
  return isElectronRuntime();
}
