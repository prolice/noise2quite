/** Wait after the n-th failure in a row: 5, 10, 20, 40, then 60 s. A server in trouble is not hammered. */
export function retryDelayMs(failures: number): number {
  return Math.min(5_000 * 2 ** (failures - 1), 60_000);
}
