import { Logger } from "pino";
import { AddressTagService } from "./addressTagService";

const request = jest.fn();
jest.mock("graphql-request", () => ({
  GraphQLClient: jest.fn(() => ({ request })),
}));

const ADDRESS = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const DAY = 24 * 60 * 60 * 1000;
const logger = {
  info: jest.fn(),
  debug: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;

let registeredKeys: string[];
let discoveryFails: boolean;
let discoveryQueries: number;
let tagQueries: string[];

// Lets the background refresh finish.
const settle = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};

const lookUp = (service: AddressTagService, chains: string[]) =>
  service.getAddressTags({ chains, addresses: [ADDRESS] });

beforeEach(() => {
  process.env.GRAPHQL_ENDPOINT_TYPE = "envio";
  jest.useFakeTimers();
  registeredKeys = [`eip155:1:${ADDRESS}`, `eip155:100:${ADDRESS}`];
  discoveryFails = false;
  discoveryQueries = 0;
  tagQueries = [];
  request.mockReset();
  request.mockImplementation(async (query: string) => {
    if (!query.includes("query IndexedChains")) {
      tagQueries.push(query);
      return { TagData: [], TokenData: [], CdnData: [] };
    }
    discoveryQueries++;
    if (discoveryFails) throw new Error("GraphQL Error (Code: 429)");
    const prefixes = [...query.matchAll(/_nilike: "([^"]*)%"/g)].map((m) => m[1]);
    const exact = [...query.matchAll(/_neq: "([^"]*)"/g)].map((m) => m[1]);
    const key0 = registeredKeys.find(
      (key) => !exact.includes(key) && !prefixes.some((p) => key.startsWith(p))
    );
    return { LItem: key0 ? [{ key0 }] : [] };
  });
});

afterEach(() => jest.useRealTimers());

const startedService = async () => {
  const service = new AddressTagService(logger);
  await lookUp(service, ["1"]);
  await settle();
  tagQueries = [];
  return service;
};

test("answers empty without a tag query when no chain has items", async () => {
  const service = await startedService();

  expect(await lookUp(service, ["369"])).toEqual({
    addresses: [{ [ADDRESS]: [] }],
  });
  expect(tagQueries).toHaveLength(0);
});

test("queries only the chains that have items", async () => {
  const service = await startedService();

  await lookUp(service, ["369", "100"]);

  expect(tagQueries).toHaveLength(1);
  expect(tagQueries[0]).toContain("eip155:100:");
  expect(tagQueries[0]).not.toContain("eip155:369:");
});

test("does not filter until the chains are known", async () => {
  discoveryFails = true;
  const service = await startedService();

  await lookUp(service, ["369"]);

  expect(tagQueries).toHaveLength(1);
});

test("retries a failed discovery after a minute, not on every request", async () => {
  discoveryFails = true;
  const service = await startedService();
  await lookUp(service, ["369"]);
  await settle();
  expect(discoveryQueries).toBe(1);

  discoveryFails = false;
  jest.advanceTimersByTime(60 * 1000);
  await lookUp(service, ["1"]);
  await settle();
  tagQueries = [];
  await lookUp(service, ["369"]);

  expect(tagQueries).toHaveLength(0);
});

test("picks up a new chain once a day, with a query per new chain", async () => {
  const service = await startedService();
  registeredKeys.push(`eip155:369:${ADDRESS}`);
  const before = discoveryQueries;

  jest.advanceTimersByTime(DAY - 1);
  await lookUp(service, ["369"]);
  await settle();
  expect(discoveryQueries).toBe(before);
  expect(tagQueries).toHaveLength(0);

  jest.advanceTimersByTime(1);
  await lookUp(service, ["369"]);
  await settle();
  await lookUp(service, ["369"]);

  expect(discoveryQueries).toBe(before + 2);
  expect(tagQueries).toHaveLength(1);
});

test("keeps filtering with the previous chains when a daily refresh fails", async () => {
  const service = await startedService();
  discoveryFails = true;

  jest.advanceTimersByTime(DAY);
  await lookUp(service, ["369"]);
  await settle();
  await lookUp(service, ["369"]);

  expect(tagQueries).toHaveLength(0);
});

test("skips registered items with a malformed address", async () => {
  registeredKeys.unshift("eip155:", `eip155:${ADDRESS}`);
  const service = await startedService();

  await lookUp(service, ["100"]);
  await lookUp(service, ["369"]);

  expect(tagQueries).toHaveLength(1);
});
