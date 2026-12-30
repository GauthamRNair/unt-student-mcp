// An answer this new is used as it is. An older one is still used, but read again
// in the background for the next call.
const NEW_MS = 60_000;
// After this, the call waits for a new read.
const RECENT_MS = 5 * 60_000;
const MAX_ANSWERS = 100;

/**
 * Keeps recent answers in memory, so that asking again doesn't wait for UNT.
 * Nothing is read unless a tool is called, so an idle server sends no requests.
 */
export class RecentAnswers {
  #session;
  #now;
  #answers = new Map();
  #refreshing = new Set();

  constructor(session, { now = Date.now } = {}) {
    this.#session = session;
    this.#now = now;
  }

  /** Resolves to { value, readAt }, where readAt is null for a new read. */
  async read(key, source, { fresh = false } = {}) {
    const answer = this.#answers.get(key);
    const age = answer ? this.#now() - answer.readAt : Infinity;
    if (!fresh && age >= 0 && age < RECENT_MS) {
      if (age >= NEW_MS) this.#refresh(key, source);
      return answer;
    }
    return { value: await this.#readNow(key, source), readAt: null };
  }

  async signOut() {
    this.#answers = new Map();
    await this.#session.signOut();
  }

  async #readNow(key, source, options) {
    // Signing out replaces the map, so a read that was under way can't put its answer back.
    const answers = this.#answers;
    const startedAt = this.#now();
    try {
      const value = await this.#session.read(source, options);
      answers.delete(key);
      answers.set(key, { value, readAt: startedAt });
      if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value);
      return value;
    } catch (error) {
      // The session may have ended or the page changed, so the old answer can't be trusted.
      answers.delete(key);
      throw error;
    }
  }

  #refresh(key, source) {
    if (this.#refreshing.has(key)) return;
    this.#refreshing.add(key);
    this.#readNow(key, source, { background: true })
      // The next call reads again and reports any problem.
      .catch(() => {})
      .finally(() => this.#refreshing.delete(key));
  }
}
