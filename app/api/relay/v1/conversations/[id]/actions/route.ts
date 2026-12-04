import { z } from "zod";
import { addInternal, setMode, setStatus } from "@/lib/leads/conversations";
import { proposeDraft } from "@/lib/leads/drafts";
import { json, readJson, route, serviceActor } from "@/lib/leads/http";

type Ctx = { params: Promise<{ id: string }> };

/** The AIC OS person who clicked, for the audit trail. Never used for authorization here. */
const By = z.string().regex(/^[A-Za-z0-9_.@:-]{1,100}$/);

const Action = z.discriminatedUnion("action", [
  /** A staff reply written in AIC OS. Stored as a SERVICE draft, never sent here: AIC OS then signs a grant and calls drafts/:id/send. */
  z.object({ action: z.literal("staff_draft"), body: z.string().min(1).max(5000), by: By }).strict(),
  /** A private note for colleagues. Never shown to the customer. */
  z.object({ action: z.literal("note"), body: z.string().min(1).max(10_000), by: By }).strict(),
  z.object({ action: z.literal("close"), by: By }).strict(),
  z.object({ action: z.literal("reopen"), by: By }).strict(),
  /** Hand back to AIC OS (supervised): its drafts resume and still need approval. */
  z.object({ action: z.literal("resume"), by: By }).strict(),
]);

/**
 * CL-3205: the inbox actions AIC OS's portal needs on live threads, for a service key. The signed-in
 * equivalents are app/api/leads/conversations/[id]/actions. A staff draft needs messages:send; the rest
 * need assist:write. The actor is the service (not the agent), named after the person who clicked.
 */
export const POST = route<Ctx>(async (request, { params }) => {
  const id = (await params).id;
  const a = Action.parse(await readJson(request));
  const key = await serviceActor(request, a.action === "staff_draft" ? "messages:send" : "assist:write");
  const actor = { kind: "SERVICE" as const, id: `aicos:${a.by}`, workspaceId: key.workspaceId };
  switch (a.action) {
    case "staff_draft": {
      const draft = await proposeDraft(actor, id, { body: a.body }, request.headers.get("idempotency-key") ?? undefined);
      return json({ draftId: draft.id, status: draft.status, bodySha256: draft.bodySha256, workspaceId: draft.workspaceId }, 201);
    }
    case "note": {
      const m = await addInternal(actor, id, "NOTE", a.body);
      return json({ messageId: m.id }, 201);
    }
    case "close": await setStatus(actor, id, "CLOSED"); break;
    case "reopen": await setStatus(actor, id, "OPEN"); break;
    case "resume": await setMode(actor, id, "SUPERVISED"); break;
  }
  return json({ ok: true });
});
