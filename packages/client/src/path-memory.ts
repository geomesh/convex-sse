const SILENT_NATIVE_ENDS_BEFORE_PROXY = 2;
const PROXY_REST_MS = 60_000;
const FAILED_TAKEOVER_MEMORY_MS = 60_000;
const RACE_DELAY_FACTORS = [1, 4, Number.POSITIVE_INFINITY];
const LONGEST_ANSWER_WAIT_FACTOR = 8;

export interface PathMemory {
  proxyPreferred(): boolean;
  raceDelayFactor(): number;
  answerWaitFactor(): number;
  nativeAnswered(): void;
  nativeReachedBackend(): void;
  nativeEndedSilent(): void;
  nativeWentQuiet(): void;
  proxyAnswered(outranNative: boolean): void;
  proxyFailed(tookOverInVain: boolean): void;
  proxyWentQuiet(tookOverInVain: boolean): void;
  proxyDropped(tookOverInVain: boolean): void;
  proxyTookOverInVain(): void;
}

export function createPathMemory(retryNativeAfterMs: number): PathMemory {
  let proxyPreferredUntil = 0;
  let proxyRestsUntil = 0;
  let silentNativeEnds = 0;
  let unansweredCuts = 0;
  let failedTakeovers = 0;
  let failedTakeoversUntil = 0;

  const preferProxy = (): void => {
    proxyPreferredUntil = Date.now() + retryNativeAfterMs;
    silentNativeEnds = 0;
  };
  // A proxy that wins the race and then fails would win the next race and fail the same way.
  const noteFailedTakeover = (): void => {
    failedTakeovers = Date.now() < failedTakeoversUntil ? failedTakeovers + 1 : 1;
    failedTakeoversUntil = Date.now() + FAILED_TAKEOVER_MEMORY_MS;
  };
  const proxyFailed = (tookOverInVain: boolean): void => {
    proxyPreferredUntil = 0;
    proxyRestsUntil = Date.now() + PROXY_REST_MS;
    silentNativeEnds = 0;
    if (tookOverInVain) noteFailedTakeover();
  };

  return {
    proxyPreferred: () => Date.now() < proxyPreferredUntil,
    raceDelayFactor: () => {
      const remembered = Date.now() < failedTakeoversUntil ? failedTakeovers : 0;
      return RACE_DELAY_FACTORS[Math.min(remembered, RACE_DELAY_FACTORS.length - 1)] ?? 1;
    },
    answerWaitFactor: () => Math.min(2 ** unansweredCuts, LONGEST_ANSWER_WAIT_FACTOR),
    nativeAnswered: () => {
      silentNativeEnds = 0;
      unansweredCuts = 0;
    },
    nativeReachedBackend: () => {
      silentNativeEnds = 0;
    },
    nativeEndedSilent: () => {
      // While the proxy is down too, a failure says nothing about which path is the better one.
      if (Date.now() < proxyRestsUntil) return;
      silentNativeEnds += 1;
      if (silentNativeEnds >= SILENT_NATIVE_ENDS_BEFORE_PROXY) preferProxy();
    },
    nativeWentQuiet: () => {
      unansweredCuts += 1;
      preferProxy();
    },
    proxyAnswered: (outranNative) => {
      proxyRestsUntil = 0;
      unansweredCuts = 0;
      if (outranNative) preferProxy();
    },
    proxyFailed,
    proxyWentQuiet: (tookOverInVain) => {
      unansweredCuts += 1;
      proxyFailed(tookOverInVain);
    },
    proxyDropped: (tookOverInVain) => {
      proxyPreferredUntil = 0;
      if (tookOverInVain) noteFailedTakeover();
    },
    proxyTookOverInVain: noteFailedTakeover,
  };
}
