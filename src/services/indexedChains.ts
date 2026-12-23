import { Logger } from "pino";

const REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 60 * 1000;
const MAX_QUERIES_PER_REFRESH = 100;

/**
 * Returns the key0 of one registered EIP155 item that matches none of the
 * exclusions (GraphQL conditions), or null when there is none left.
 */
export type FindKey0 = (exclusions: string[]) => Promise<string | null>;

/**
 * Knows which chains have at least one item in the registries, so that requests
 * for other chains do not spend indexer quota. A chain is never removed: asking
 * for one that no longer has items is harmless.
 */
export class IndexedChains {
  private chains = new Set<string>();
  private exclusions: string[] = [];
  private loaded = false;
  private refreshing = false;
  private nextRefresh = 0;

  constructor(
    private readonly findKey0: FindKey0,
    private readonly logger: Logger
  ) {}

  /**
   * Keeps the chains that have items. Returns all of them until the first
   * refresh completes. A due refresh runs in the background.
   */
  filter(chains: string[]): string[] {
    if (!this.refreshing && Date.now() >= this.nextRefresh) {
      void this.refresh();
    }
    return this.loaded
      ? chains.filter((chainId) => this.chains.has(chainId))
      : chains;
  }

  private async refresh(): Promise<void> {
    this.refreshing = true;
    try {
      await this.discover();
      this.loaded = true;
      this.nextRefresh = Date.now() + REFRESH_INTERVAL_MS;
      this.logger.info(`Chains with items: ${[...this.chains].join(", ")}`);
    } catch (error) {
      this.nextRefresh = Date.now() + RETRY_INTERVAL_MS;
      this.logger.warn(`Could not refresh the chains with items: ${error}`);
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * Asks for an item outside the known chains until there is none, so a refresh
   * with nothing new takes a single query.
   */
  private async discover(): Promise<void> {
    for (let i = 0; i < MAX_QUERIES_PER_REFRESH; i++) {
      const key0 = await this.findKey0(this.exclusions);
      if (key0 === null) return;

      const chainId = key0.match(/^eip155:(\d+):/i)?.[1];
      if (chainId) {
        this.chains.add(chainId);
        this.exclusions.push(`{ key0: { _nilike: "eip155:${chainId}:%" } }`);
      } else {
        // Malformed item: skip only that one.
        this.exclusions.push(`{ key0: { _neq: ${JSON.stringify(key0)} } }`);
      }
    }
    throw new Error(`more than ${MAX_QUERIES_PER_REFRESH} queries needed`);
  }
}
