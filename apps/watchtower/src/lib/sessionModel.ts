// The model one session is running, as a row in a list can say it.
//
// The gateway sends the two halves separately because they come from different
// places: pi's footer names `(provider) model`, and a transcript's `model_change`
// line records both. A row has one line for it, so this is the one place that
// decides how they are joined — `provider/model`, with the provider not repeated
// when the model id already starts with it (`openrouter` +
// `openrouter/free` is one provider, not two).

export interface SessionModel {
  provider: string | null;
  model: string | null;
}

export function sessionModelLabel(model: SessionModel | null | undefined): string | null {
  if (!model) return null;
  const provider = model.provider?.trim() || null;
  const id = model.model?.trim() || null;
  if (!provider && !id) return null;
  if (provider && id) return id.startsWith(`${provider}/`) ? id : `${provider}/${id}`;
  return provider ?? id;
}
