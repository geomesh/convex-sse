const SILENT_NATIVE_ENDS_BEFORE_PROXY = 2;
const PROXY_REST_MS = 60_000;

export interface PathMemory {
  proxyPreferred(): boolean;
  proxyRests(): boolean;
  nativeAnswered(): void;
  nativeEndedSilent(): void;
  nativeWentQuiet(): void;
  proxyAnswered(outranNative: boolean): void;
  proxyEndedSilent(): void;
  proxyBroke(): void;
}

export function createPathMemory(retryNativeAfterMs: number): PathMemory {
  let proxyPreferredUntil = 0;
  let proxyRestsUntil = 0;
  let silentNativeEnds = 0;

  const proxyRests = (): boolean => Date.now() < proxyRestsUntil;
  const preferProxy = (): void => {
    if (proxyRests()) return;
    proxyPreferredUntil = Date.now() + retryNativeAfterMs;
    silentNativeEnds = 0;
  };

  return {
    proxyPreferred: () => Date.now() < proxyPreferredUntil,
    proxyRests,
    nativeAnswered: () => {
      silentNativeEnds = 0;
    },
    nativeEndedSilent: () => {
      silentNativeEnds += 1;
      if (silentNativeEnds >= SILENT_NATIVE_ENDS_BEFORE_PROXY) preferProxy();
    },
    nativeWentQuiet: preferProxy,
    proxyAnswered: (outranNative) => {
      proxyRestsUntil = 0;
      if (outranNative) preferProxy();
    },
    proxyEndedSilent: () => {
      proxyPreferredUntil = 0;
      proxyRestsUntil = Date.now() + PROXY_REST_MS;
      // With both paths down the network is, and that says nothing against the native one.
      silentNativeEnds = 0;
    },
    proxyBroke: () => {
      proxyPreferredUntil = 0;
    },
  };
}
