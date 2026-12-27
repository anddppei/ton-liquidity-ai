export interface TimestampedObservation {
  timestamp: string;
}

export interface WalkForwardFold<T extends TimestampedObservation> {
  index: number;
  training: T[];
  testing: T[];
  trainingStart: string;
  trainingEnd: string;
  testingStart: string;
  testingEnd: string;
}

/**
 * Creates chronological expanding-window folds.
 * Each test window begins strictly after its training window, preventing
 * future observations from leaking into the training segment.
 */
export function createWalkForwardFolds<T extends TimestampedObservation>(
  observations: readonly T[],
  minTrainBars: number,
  testBars: number,
  stepBars = testBars,
  maxFolds = Number.MAX_SAFE_INTEGER,
): WalkForwardFold<T>[] {
  for (const [name, value] of [
    ["minTrainBars", minTrainBars],
    ["testBars", testBars],
    ["stepBars", stepBars],
    ["maxFolds", maxFolds],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive safe integer`);
    }
  }

  let previous = Number.NEGATIVE_INFINITY;
  for (const observation of observations) {
    const timestamp = Date.parse(observation.timestamp);
    if (!Number.isFinite(timestamp) || timestamp <= previous) {
      throw new Error("Observations must have valid, strictly increasing timestamps");
    }
    previous = timestamp;
  }

  const folds: WalkForwardFold<T>[] = [];
  for (
    let testStart = minTrainBars;
    testStart + testBars <= observations.length && folds.length < maxFolds;
    testStart += stepBars
  ) {
    const training = observations.slice(0, testStart);
    const testing = observations.slice(testStart, testStart + testBars);
    folds.push({
      index: folds.length,
      training,
      testing,
      trainingStart: training[0]!.timestamp,
      trainingEnd: training[training.length - 1]!.timestamp,
      testingStart: testing[0]!.timestamp,
      testingEnd: testing[testing.length - 1]!.timestamp,
    });
  }
  return folds;
}
