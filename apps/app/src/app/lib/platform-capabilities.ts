import { isElectronRuntime, isLocalHealthcareProfile } from "./runtime-env";

export type PlatformCapabilities = {
  nativeFilePicker: boolean;
  revealInFileManager: boolean;
  terminal: boolean;
  autoUpdate: boolean;
  osNotifications: boolean;
  localRuntimeControl: boolean;
  desktopBootstrap: boolean;
};

export function platformCapabilities(): PlatformCapabilities {
  const desktop = isElectronRuntime();
  const healthcare = isLocalHealthcareProfile();
  return {
    nativeFilePicker: desktop,
    revealInFileManager: desktop,
    terminal: desktop && !healthcare,
    autoUpdate: desktop && !healthcare,
    osNotifications: desktop,
    localRuntimeControl: desktop,
    desktopBootstrap: desktop,
  };
}
