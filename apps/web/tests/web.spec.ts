import { expect, test } from "@playwright/test";

// The console only speaks HTTP/SSE to the headless control plane, so the test
// intercepts those two endpoints and never needs a Runtime or a model.
test("connects, sends a prompt, renders SSE frames and resolves an approval", async ({ page }) => {
  const calls: Record<string, unknown>[] = [];
  await page.route("**/control", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}") as Record<string, unknown>;
    calls.push(body);
    const answers: Record<string, unknown> = {
      "sessions.list": { ok: true, sessions: [{ session_id: "s1", title: "First task" }] },
      "runtime.run": { ok: true, runId: "r1", session: body.session },
      "inbox.list": {
        ok: true,
        items: [
          {
            id: "i1",
            session_id: "s1",
            kind: "approval",
            title: "Approve write_file",
            body: "The agent wants to write a file.",
            state: "pending",
            resolution: null,
          },
        ],
      },
      "inbox.resolve": { ok: true },
    };
    await route.fulfill({ json: answers[String(body.op)] ?? { ok: false, error: "unknown operation" } });
  });
  await page.route("**/events", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: 'id: 1\ndata: {"type":"assistant_message","sessionId":"s1","payload":{"text":"Hello from the agent"}}\n\n',
    });
  });

  await page.goto("/");
  await page.getByLabel("Server").fill("http://127.0.0.1:8766");
  await page.getByLabel("Token").fill("secret");
  await page.getByRole("button", { name: "Connect" }).click();

  await page.getByRole("button", { name: "First task" }).click();
  await expect(page.getByTestId("transcript")).toContainText("Hello from the agent");

  await page.getByLabel("Prompt").fill("Do the thing");
  await page.getByRole("button", { name: "Send" }).click();
  await expect
    .poll(() =>
      calls.some(
        (call) =>
          call.op === "runtime.run" && call.session === "s1" && call.input === "Do the thing",
      ),
    )
    .toBe(true);

  const approval = page.getByTestId("inbox-i1");
  await expect(approval).toContainText("Approve write_file");
  await approval.getByRole("button", { name: "Allow" }).click();
  await expect
    .poll(() =>
      calls.some(
        (call) => call.op === "inbox.resolve" && call.id === "i1" && call.resolution === "allow",
      ),
    )
    .toBe(true);
});
