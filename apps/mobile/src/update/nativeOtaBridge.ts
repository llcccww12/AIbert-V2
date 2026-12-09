import { requireOptionalNativeModule } from 'expo-modules-core';
import type { NativeOtaBridge } from './nativeOtaRequestCoordinator';

/** Capability comes from the installed native binary, not the downloaded manifest. */
export function getNativeOtaBridge(): NativeOtaBridge | null {
  const module = requireOptionalNativeModule<Partial<NativeOtaBridge>>('ExpoUpdates');
  if (typeof module?.aibertSelfHostOtaCapabilities !== 'function') return null;
  if (typeof module.aibertBeginSelfHostOtaRequest !== 'function' ||
    typeof module.aibertFinishSelfHostOtaRequest !== 'function') {
    throw new Error('incomplete-native-ota-contract');
  }
  return module as NativeOtaBridge;
}
