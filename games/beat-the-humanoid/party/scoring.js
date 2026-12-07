// The simulation records one contact event per step, even if several pairs touch.
export function partyScore(result) {
  const steps = result.elapsed_steps;
  const observations = result.observation_count;
  const contacts = result.contact_events?.length ?? 0;
  if (!Number.isInteger(steps) || steps < 0 || steps > result.step_limit ||
      !Number.isInteger(observations) || observations < 0 || observations > result.max_observations ||
      contacts > steps + 1) {
    throw Error('The game returned an invalid party result.');
  }
  const penalty = 5 * contacts * (contacts + 1);
  return { steps, contacts, penalty, observations, total: steps + penalty + observations };
}
