const SILENT_NATIVE_ENDS_BEFORE_PROXY = 2;
const PROXY_REST_MS = 60_000;

export interface PathMemory {
  proxyPreferred(): boolean;
  proxyRestMs(): number;
  proxyRacesLate(): boolean;
  nativeAnswered(): void;
  nativeEndedSilent(): void;
  nativeWentQuiet(): void;
  proxyAnswered(outranNative: boolean): void;
  proxyFailed(afterOutrunningNative: boolean): void;
  proxyDropped(): void;
}

export function createPathMemory(retryNativeAfterMs: number): PathMemory {
  let proxyPreferredUntil = 0;
  let proxyRestsUntil = 0;
  let proxyRacesLateUntil = 0;
  let silentNativeEnds = 0;

  const proxyRestMs = (): number => Math.max(0, proxyRestsUntil - Date.now());
  const proxyRests = (): boolean => proxyRestMs() > 0;
  const preferProxy = (): void => {
    if (proxyRests()) return;
    proxyPreferredUntil = Date.now() + retryNativeAfterMs;
    silentNativeEnds = 0;
  };

  return {
    proxyPreferred: () => Date.now() < proxyPreferredUntil,
    proxyRestMs,
    proxyRacesLate: () => Date.now() < proxyRacesLateUntil,
    nativeAnswered: () => {
      silentNativeEnds = 0;
    },
    nativeEndedSilent: () => {
      // While the proxy is down too, a failure says nothing about which path is the better one.
      if (proxyRests()) return;
      silentNativeEnds += 1;
      if (silentNativeEnds >= SILENT_NATIVE_ENDS_BEFORE_PROXY) preferProxy();
    },
    nativeWentQuiet: preferProxy,
    proxyAnswered: (outranNative) => {
      proxyRestsUntil = 0;
      if (outranNative) preferProxy();
    },
    proxyFailed: (afterOutrunningNative) => {
      proxyPreferredUntil = 0;
      proxyRestsUntil = Date.now() + PROXY_REST_MS;
      silentNativeEnds = 0;
      // Racing again at once would take the connection from a slow native path and fail the same way.
      if (afterOutrunningNative) proxyRacesLateUntil = proxyRestsUntil;
    },
    proxyDropped: () => {
      proxyPreferredUntil = 0;
    },
  };
}
