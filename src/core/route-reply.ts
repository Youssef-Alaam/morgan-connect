import type { Turn } from '../data/index.js';
import { ROUTE_OFF_REPLY, type Gate } from '../policy/index.js';

export { ROUTE_OFF_REPLY };

/**
 * Before the model is called: may this route be used (terms policy file, M3-2a) and has the admin
 * switched it off (M2-15e)? Either: record the refusal and answer with the sentence. No model call
 * is made. A route nobody named is not checked; a named route with no gate is refused. Both checks
 * run once per turn, here: the compaction that may follow the answer in the same turn is not checked
 * again, so a route switched off or expired in between is not stopped until the next turn.
 */
export async function refusedForRoute(
  deps: { route?: string | undefined; gate?: Pick<Gate, 'refuseModelCall'> | undefined },
  turn: Turn,
): Promise<string | undefined> {
  if (deps.route === undefined) return undefined;
  // Fail closed: a named route is never answered without the gate's checks.
  if (deps.gate === undefined) return ROUTE_OFF_REPLY;
  const { channel, chatId, id: turnId } = turn;
  return deps.gate.refuseModelCall({ channel, chatId, turnId }, deps.route);
}
