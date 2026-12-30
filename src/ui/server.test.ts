import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createUiServer, readProjects } from "./server.js";

const request = {
  projectId: "2",
  message: "Tâche simulée",
  history: [{ role: "user", text: "Ancien message" }],
  providers: { Generator: "Claude", Critic: "Codex", Reviser: "Claude" },
  notes: { Generator: "Insister sur les tests", Critic: "", Reviser: "" },
};

test("UI : diffuse le workflow et utilise le projet et les rôles choisis", async (t) => {
  const calls: string[] = [];
  const projects = [
    { id: "1", name: "Premier", root: "dossier-privé-1" },
    { id: "2", name: "Second", root: "dossier-privé-2" },
  ];
  const server = createUiServer(projects, (project) => {
    assert.equal(project, projects[1]);
    return {
      async Codex(prompt) {
        assert.match(prompt, /Rôle Critic/);
        assert.match(prompt, /Proposition Claude/);
        calls.push("Codex");
        return "Critique Codex";
      },
      async Claude(prompt) {
        calls.push("Claude");
        if (prompt.includes("Rôle Generator")) {
          assert.match(prompt, /Insister sur les tests/);
          assert.match(prompt, /Ancien message/);
          return "Proposition Claude";
        }
        assert.match(prompt, /Critique Codex/);
        return "Révision Claude";
      },
    };
  }, true);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = await (await fetch(`${url}/api/projects`)).text();
  assert.match(config, /Second/);
  assert.doesNotMatch(config, /dossier-privé/);
  const page = await fetch(url);
  assert.match(await page.text(), /Équipe d’agents/);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);

  const post = (body: object, origin = url) => fetch(`${url}/api/run`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
  assert.equal((await post(request, "https://example.invalid")).status, 403);
  assert.equal((await post({ ...request, projectId: "dossier-privé-2" })).status, 400);
  assert.equal((await post({ ...request, providers: { ...request.providers, Generator: "Autre" } })).status, 400);
  assert.deepEqual(calls, []);

  const response = await post(request);
  assert.match(response.headers.get("content-type") ?? "", /ndjson/);
  const records = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(calls, ["Claude", "Codex", "Claude"]);
  assert.equal(records.at(-1).result.final, "Révision Claude");
  assert.equal(records.at(-1).report.totalAttempts, 3);
  assert.deepEqual(records.filter((item) => item.event?.type === "stage.started")
    .map((item) => item.event.provider), calls);
});

test("UI : refuse un dossier relatif dans la configuration locale", () => {
  assert.throws(() => readProjects('{"Projet":".."}', process.cwd()), /chemin absolu/);
  assert.equal(readProjects(undefined, process.cwd())[0].id, "1");
});
