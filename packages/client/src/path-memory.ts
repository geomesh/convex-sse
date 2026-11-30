const SILENT_NATIVE_ENDS_BEFORE_PROXY = 2;
const PROXY_REST_MS = 60_000;
const RACE_DELAY_FACTORS = [1, 4, Number.POSITIVE_INFINITY];
const LONGEST_ANSWER_WAIT_FACTOR = 4;

export interface PathMemory {
  proxyPreferred(): boolean;
  raceDelayFactor(): number;
  answerWaitFactor(): number;
  nativeAnswered(openedPromptly: boolean): void;
  nativeReachedBackend(): void;
  nativeEndedSilent(): void;
  nativeWentQuiet(): void;
  nativeRanAlone(): void;
  proxyAnswered(outranNative: boolean): void;
  proxyServedWell(): void;
  proxyFailed(tookOverInVain: boolean): void;
  proxyWentQuiet(tookOverInVain: boolean): void;
  proxyDropped(tookOverInVain: boolean): void;
}

export function createPathMemory(retryNativeAfterMs: number): PathMemory {
  let proxyPreferredUntil = 0;
  let proxyRestsUntil = 0;
  let silentNativeEnds = 0;
  let unansweredCuts = 0;
  let failedTakeovers = 0;

  const preferProxy = (): void => {
    proxyPreferredUntil = Date.now() + retryNativeAfterMs;
    silentNativeEnds = 0;
  };
  const proxyFailed = (tookOverInVain: boolean): void => {
    proxyPreferredUntil = 0;
    proxyRestsUntil = Date.now() + PROXY_REST_MS;
    silentNativeEnds = 0;
    // A proxy that wins the race and then fails would win the next race and fail the same way.
    if (tookOverInVain) failedTakeovers += 1;
  };

  return {
    proxyPreferred: () => Date.now() < proxyPreferredUntil,
    raceDelayFactor: () =>
      RACE_DELAY_FACTORS[Math.min(failedTakeovers, RACE_DELAY_FACTORS.length - 1)] ?? 1,
    answerWaitFactor: () => Math.min(2 ** unansweredCuts, LONGEST_ANSWER_WAIT_FACTOR),
    nativeAnswered: (openedPromptly) => {
      silentNativeEnds = 0;
      unansweredCuts = 0;
      // A native path this quick never meets the proxy in a race, so nothing needs holding back.
      if (openedPromptly) failedTakeovers = 0;
    },
    nativeReachedBackend: () => {
      silentNativeEnds = 0;
    },
    nativeEndedSilent: () => {
      // The proxy is held back for the sake of a native path that works, which this one did not.
      failedTakeovers = 0;
      // While the proxy is down too, a failure says nothing about which path is the better one.
      if (Date.now() < proxyRestsUntil) return;
      silentNativeEnds += 1;
      if (silentNativeEnds >= SILENT_NATIVE_ENDS_BEFORE_PROXY) preferProxy();
    },
    nativeWentQuiet: () => {
      unansweredCuts += 1;
      preferProxy();
    },
    nativeRanAlone: () => {
      failedTakeovers = Math.min(failedTakeovers, 1);
    },
    proxyAnswered: (outranNative) => {
      proxyRestsUntil = 0;
      if (outranNative) preferProxy();
    },
    // One answer is not enough: a proxy can answer the handshake and fail every request after it.
    proxyServedWell: () => {
      unansweredCuts = 0;
      failedTakeovers = 0;
    },
    proxyFailed,
    proxyWentQuiet: (tookOverInVain) => {
      unansweredCuts += 1;
      proxyFailed(tookOverInVain);
    },
    proxyDropped: (tookOverInVain) => {
      proxyPreferredUntil = 0;
      if (tookOverInVain) failedTakeovers += 1;
    },
  };
}
