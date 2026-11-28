import { DEFAULT_ROUTES_FILE, findRoute, loadRoutePolicy, routeAllowed } from './routes.js';
import { SAFETY_ROUTE } from './safety-model.js';

export interface SetupCheck {
  /** The SAFETY_MODEL setting. */
  model: string | undefined;
  /** Is there an Anthropic API key (or a test engine standing in for one)? */
  hasKey: boolean;
  routesFile?: string;
  now?: Date;
}

/** Setup is not finished until the admin names a safety model on an API key route that is on. Throws a plain message; returns the model id. */
export function assertSafetyReady({
  model,
  hasKey,
  routesFile = DEFAULT_ROUTES_FILE,
  now = new Date(),
}: SetupCheck): string {
  if (model === undefined) {
    throw new Error(
      'Setup is not finished: set SAFETY_MODEL to the Anthropic model that checks actions.',
    );
  }
  if (!hasKey) {
    throw new Error(
      'Setup is not finished: SAFETY_MODEL runs on an API key, so set ANTHROPIC_API_KEY.',
    );
  }
  const route = findRoute(loadRoutePolicy(routesFile), SAFETY_ROUTE);
  const verdict = route === undefined ? undefined : routeAllowed(route, now);
  if (verdict?.ok !== true) {
    const why = verdict === undefined ? 'the route is not listed.' : verdict.reason;
    throw new Error(
      `Setup is not finished: the route for SAFETY_MODEL is off in the terms policy file. ${why}`,
    );
  }
  return model;
}
