// Turning text into numbers. The Worker, the scripts and the tests share this
// file, so passages and questions are always embedded the same way.

export const DIMENSIONS = 1024;
export const MODEL = "@cf/baai/bge-m3";

export interface Embedder {
  /** Saved with every embedding. Two models' numbers can't be compared. */
  model: string;
  /** The lowest similarity each search accepts. Each model scores differently. */
  thresholds: { policy: number; product: number };
  embed(texts: string[]): Promise<number[][]>;
}

/** Fails loudly if the model returns anything the vector columns can't hold. */
export function checkVectors(data: unknown, expected: number): number[][] {
  if (!Array.isArray(data) || data.length !== expected) {
    throw new Error(`The embeddings model returned the wrong number of vectors, not ${expected}`);
  }
  for (const vector of data) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every(Number.isFinite)) {
      throw new Error(`The embeddings model returned a vector that isn't ${DIMENSIONS} numbers`);
    }
  }
  return data as number[][];
}

/** The real model, however it is reached: the Worker's binding or the REST API. */
export function bgeM3(run: (texts: string[]) => Promise<unknown>): Embedder {
  return {
    model: MODEL,
    // Tuned with `npm run eval:retrieval`. See SEARCH.md.
    thresholds: { policy: 0.5, product: 0.6 },
    async embed(texts) {
      const vectors: number[][] = [];
      // Small batches keep one request well inside the model's limits.
      for (let at = 0; at < texts.length; at += 50) {
        const batch = texts.slice(at, at + 50);
        vectors.push(...checkVectors(await run(batch), batch.length));
      }
      return vectors;
    },
  };
}

// The test embedder is not a model. It counts words, after folding a short list
// of synonyms, so tests and CI need no network. It shows that retrieval is wired
// correctly, and says nothing about how good the real model is.
const SKIP = new Set(
  "a an and any are as at be been before by can could do does for from get give has have how i if in is it its may me much must my no not of off on or our over shall should so than that the their them then there these they this to until us was we what when which who will with within would you your".split(" "),
);
const SYNONYMS: Record<string, string> = {
  shop: "customer", buyer: "customer", client: "customer",
  brand: "new", first: "new",
  knock: "discount", reduction: "discount",
  bring: "return", back: "return", refund: "return",
  broken: "faulty", damaged: "damage", crushed: "damage",
  carton: "goods", cartons: "goods", item: "goods", items: "goods", box: "goods",
  truck: "delivery", ship: "delivery",
  pays: "pay", paid: "pay", paying: "pay", payment: "pay",
  later: "credit",
  sign: "approval", approve: "approval", approved: "approval",
  large: "above",
  parcel: "parcels", seal: "sealing", shut: "sealing",
};

export function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [])
    .map((word) => SYNONYMS[word] ?? word)
    .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word))
    .map((word) => SYNONYMS[word] ?? word)
    .filter((word) => !SKIP.has(word));
}

function slot(word: string) {
  // FNV-1a: the same word always lands in the same place.
  let hash = 2166136261;
  for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 16777619);
  // Mix the bits, so that different words rarely share a place.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) % (DIMENSIONS - 1);
}

export const testEmbedder: Embedder = {
  model: "test-words-v1",
  thresholds: { policy: 0.2, product: 0.2 },
  async embed(texts) {
    return texts.map((text) => {
      const vector = new Array<number>(DIMENSIONS).fill(0);
      for (const word of new Set(words(text))) vector[slot(word)] = 1;
      // A text with no words still needs a direction.
      if (!vector.some(Boolean)) vector[DIMENSIONS - 1] = 1;
      const length = Math.hypot(...vector);
      return vector.map((x) => x / length);
    });
  },
};
