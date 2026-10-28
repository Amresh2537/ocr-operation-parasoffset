export const PREFERRED_CLAUDE_MODEL = 'claude-haiku-5-5';

export function aiModelOptions(provider, models = []) {
  if (provider !== 'anthropic') return models;
  const haiku = models.find(model => model.id === PREFERRED_CLAUDE_MODEL);
  return [haiku ? { ...haiku, name: 'Claude Haiku 5.5' } : {
    id: PREFERRED_CLAUDE_MODEL, name: 'Claude Haiku 5.5', selectable: true, support: 'access_unverified',
  }, ...models.filter(model => model.id !== PREFERRED_CLAUDE_MODEL)];
}

export function initialAiModel(provider, connection) {
  return connection.model || (provider === 'anthropic' ? PREFERRED_CLAUDE_MODEL : '');
}
