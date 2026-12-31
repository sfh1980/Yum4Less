export class WeeklyAdChainBudgetError extends Error {
  readonly chain: string;

  constructor(chain: string, budgetMs: number) {
    super(`${chain} weekly-ad ingest exceeded the ${budgetMs}ms chain budget.`);
    this.name = "WeeklyAdChainBudgetError";
    this.chain = chain;
  }
}

export async function withChainTimeBudget<T>(
  chain: string,
  budgetMs: number,
  work: () => Promise<T>,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new WeeklyAdChainBudgetError(chain, budgetMs));
        }, budgetMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
