import {
  RunnerError,
  type ContainerSpec,
  type Runner,
  type RunnerContainer,
} from '../../src/tools/index.js';

type State = 'created' | 'running' | 'paused' | 'stopped';

/** An in-memory runner for unit tests: same rules as Docker for state changes, no containers. */
export function createFakeRunner(): Runner & { specs: ContainerSpec[] } {
  const boxes = new Map<string, { spec: ContainerSpec; state: State }>();
  const specs: ContainerSpec[] = [];
  const get = (id: string) => {
    const box = boxes.get(id);
    if (!box) throw new RunnerError(`no such container ${id}`, 404);
    return box;
  };
  const move = (id: string, from: State[], to: State): Promise<void> =>
    Promise.resolve().then(() => {
      const box = get(id);
      if (!from.includes(box.state)) throw new RunnerError(`${id} is ${box.state}`, 409);
      box.state = to;
    });
  return {
    specs,
    create(spec) {
      const id = `fake-${String(boxes.size + 1)}`;
      boxes.set(id, { spec, state: 'created' });
      specs.push(spec);
      return Promise.resolve(id);
    },
    start: (id) => move(id, ['created', 'stopped'], 'running'),
    pause: (id) => move(id, ['running'], 'paused'),
    unpause: (id) => move(id, ['paused'], 'running'),
    stop: (id) => move(id, ['running', 'paused'], 'stopped'),
    remove: (id) =>
      Promise.resolve().then(() => {
        get(id);
        boxes.delete(id);
      }),
    listOwned(ownerId) {
      const found: RunnerContainer[] = [...boxes]
        .filter(([, b]) => b.spec.ownerId === ownerId)
        .map(([id, b]) => ({
          id,
          running: b.state === 'running' || b.state === 'paused',
          paused: b.state === 'paused',
        }));
      return Promise.resolve(found);
    },
  };
}
