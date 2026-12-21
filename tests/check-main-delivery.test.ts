import assert from "node:assert/strict";
import { test } from "node:test";

type Commit = { sha: string; email: string; subject: string };
type Rejected = Commit & { author: string | null };

const scriptUrl = new URL("../scripts/check-main-delivery.mjs", import.meta.url).href;
const delivery = (await import(scriptUrl)) as {
  isAllowedCommit: (commit: { subject: string; author: string | null; owner: string }) => boolean;
  main: (
    argv: string[],
    options: {
      env: Record<string, string>;
      read: (base: string, head: string) => Commit[];
      login: (sha: string, repo: string, token: string) => Promise<string | null>;
    },
  ) => Promise<Rejected[]>;
  report: (rejected: Rejected[], owner: string) => string[];
};

const owner = "the-owner";
const env = { GITHUB_REPOSITORY_OWNER: owner, GITHUB_REPOSITORY: "example/repo", GH_TOKEN: "token" };
const commit = (subject: string, sha = "0123456789abcdef", email = "contributor@example.test"): Commit => ({ sha, email, subject });

test("a squash-merge subject is allowed whatever the author", () => {
  assert.equal(delivery.isAllowedCommit({ subject: "Allow CPU-only inference when DirectML fails (#57)", author: "contributor", owner }), true);
});

test("a GitHub merge-commit subject is allowed whatever the author", () => {
  assert.equal(delivery.isAllowedCommit({ subject: "Merge pull request #53 from someone/topic", author: "contributor", owner }), true);
});

test("the owner's release commit is allowed without a pull request", () => {
  assert.equal(delivery.isAllowedCommit({ subject: "Release 0.19.0", author: owner, owner }), true);
});

test("a plain commit by a non-owner is rejected", () => {
  assert.equal(delivery.isAllowedCommit({ subject: "tweak", author: "contributor", owner }), false);
  assert.equal(delivery.isAllowedCommit({ subject: "tweak", author: null, owner }), false);
});

test("a rejected commit is reported with its subject and author", async () => {
  const commits = [commit("Land a change (#58)", "aaa"), commit("tweak", "bbb")];
  const rejected = await delivery.main(["base", "head"], {
    env,
    read: () => commits,
    login: async () => "contributor",
  });
  assert.deepEqual(
    rejected.map(({ sha, subject }) => ({ sha, subject })),
    [{ sha: "bbb", subject: "tweak" }],
  );
  const [line] = delivery.report(rejected, owner);
  assert.ok(line?.includes('"tweak"'), line);
  assert.ok(line?.includes("@contributor"), line);
});

test("a pull-request merge is not looked up in the API", async () => {
  const looked: string[] = [];
  await delivery.main([], {
    env,
    read: () => [commit("Land a change (#58)", "aaa")],
    login: async sha => {
      looked.push(sha);
      return null;
    },
  });
  assert.deepEqual(looked, []);
});

test("the owner's direct commits are looked up once per author", async () => {
  const looked: string[] = [];
  const rejected = await delivery.main([], {
    env,
    read: () => [commit("Release 0.19.0", "aaa", "owner@example.test"), commit("Release 0.18.0", "bbb", "owner@example.test")],
    login: async sha => {
      looked.push(sha);
      return owner;
    },
  });
  assert.deepEqual(looked, ["aaa"]);
  assert.deepEqual(rejected, []);
});
