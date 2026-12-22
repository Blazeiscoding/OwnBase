import { endpoints, type ID } from "@ownbase/protocol";
import { hashToken } from "../auth.js";
import type { ServerContext } from "../core/context.js";
import { HttpError } from "../httpError.js";
import {
  checkCode,
  newRecoveryCodes,
  newTwoStepSecret,
  normalRecoveryCode,
  otpauthUri,
} from "../twoStep.js";
import type { PasswordPolicy } from "./passwordPolicy.js";

const TWO_STEP_SETUP_MS = 10 * 60_000;

/**
 * Two-step sign-in (E11) for the account signed in here: whether it is on,
 * setting it up, new recovery codes and turning it off. Each change but
 * finishing the setup asks for the password, and the second step once on.
 */
export function registerTwoStep(ctx: ServerContext, { policy }: { policy: PasswordPolicy }) {
  const { store, settings, route } = ctx;

  /** Keys being set up, waiting for their first code (E11), by account. In memory. */
  const twoStepSetups = new Map<ID, { secret: string; expiresAt: number }>();

  route(endpoints.twoStep, async ({ user: me }) => {
    const second = store.accounts.twoStep(me.id);
    return { enabled: second.secret !== null, recoveryCodesLeft: second.codesLeft };
  });

  route(endpoints.startTwoStep, async ({ req, user: me, body }) => {
    // First: once it is on, the password alone is not enough to say so (S3).
    if (store.accounts.twoStep(me.id).secret)
      throw new HttpError(409, "two_step_on", "Two-step sign-in is already on.");
    await policy.confirm(req, me, body);
    const secret = newTwoStepSecret();
    twoStepSetups.set(me.id, { secret, expiresAt: Date.now() + TWO_STEP_SETUP_MS });
    return { secret, uri: otpauthUri(secret, settings.get("workspaceName"), me.handle) };
  });

  route(endpoints.enableTwoStep, async ({ user: me, body }) => {
    const setup = twoStepSetups.get(me.id);
    if (!setup || setup.expiresAt <= Date.now()) {
      twoStepSetups.delete(me.id);
      throw new HttpError(409, "two_step_setup_expired", "Setting up took too long. Start again.");
    }
    const step = checkCode(setup.secret, body.code, Date.now(), null);
    if (step === null)
      throw new HttpError(
        400,
        "invalid_two_step_code",
        "That code is not right. Enter the one your authenticator app shows now.",
      );
    const recoveryCodes = newRecoveryCodes();
    store.transaction(() =>
      store.accounts.enableTwoStep(
        me.id,
        setup.secret,
        step,
        recoveryCodes.map((code) => hashToken(normalRecoveryCode(code))),
      ),
    );
    twoStepSetups.delete(me.id);
    return { recoveryCodes };
  });

  route(endpoints.newRecoveryCodes, async ({ req, user: me, body }) => {
    await policy.confirm(req, me, body);
    if (!store.accounts.twoStep(me.id).secret)
      throw new HttpError(409, "two_step_off", "Two-step sign-in is off.");
    const recoveryCodes = newRecoveryCodes();
    store.transaction(() =>
      store.accounts.replaceRecoveryCodes(
        me.id,
        recoveryCodes.map((code) => hashToken(normalRecoveryCode(code))),
      ),
    );
    return { recoveryCodes };
  });

  route(endpoints.disableTwoStep, async ({ req, user: me, body }) => {
    await policy.confirm(req, me, body);
    store.transaction(() => store.accounts.disableTwoStep(me.id));
    return { ok: true };
  });
}
