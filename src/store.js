import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { UntError } from "./errors.js";

export const dataFolder = () => process.env.UNT_DATA_DIR || join(homedir(), ".unt-student-mcp");

/** One JSON file on this computer. It is created the first time something is saved. */
export class Store {
  #file;
  #folder;
  #queue = Promise.resolve();

  constructor(name, folder = dataFolder()) {
    this.#folder = folder;
    this.#file = join(folder, name);
  }

  async load() {
    let text;
    try {
      text = await readFile(this.#file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw new UntError(`Could not read ${this.#file} (${error.code}).`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new UntError(`${this.#file} is damaged. Fix or delete it, then try again.`);
    }
  }

  /** Passes the saved data to `change`, saves what it returns, and resolves to that. */
  update(change) {
    const run = this.#queue.then(async () => {
      const data = await change(await this.load());
      const temporary = `${this.#file}.new`;
      try {
        await mkdir(this.#folder, { recursive: true, mode: 0o700 });
        // Replacing the file in one step means a crash can't leave half of it.
        await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
        await rename(temporary, this.#file);
      } catch (error) {
        throw new UntError(`Could not save to ${this.#file} (${error.code}).`);
      }
      return data;
    });
    this.#queue = run.catch(() => {});
    return run;
  }
}
