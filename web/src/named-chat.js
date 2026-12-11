export const namedChatRecipe = kind => kind === 'general' || kind === 'email';

export function namedChatBase(model) {
  return Boolean(model?.id && (model.runtime === 'mlx' && model.revision ||
    model.runtime === 'ollama' && model.digest));
}

// Older Ollama records can recover their digest from an owned source chat.
export function hasSavedNamedBase(model) {
  return namedChatBase(model) || Boolean(model?.id && model.runtime === 'ollama');
}

export function canStartNamedChat(model) {
  return model?.kind === 'profile' || (model?.kind === 'chat' &&
    (model.chatSetupSupported ?? (namedChatBase(model.baseModel) && namedChatRecipe(model.recipeKind))));
}

export function canNameChat(task) {
  return task?.kind === 'conversation' && !task.personalProfile &&
    namedChatRecipe(task.recipeKind) && namedChatBase(task.model);
}
