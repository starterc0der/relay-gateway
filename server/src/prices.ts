import { q, q1, decrypt } from './core.ts';
import { providers } from './providers/index.ts';

/** Pull each provider's model catalog into model_prices, keeping manual overrides. */
export async function syncPrices() {
  let n = 0;
  for (const p of Object.values(providers)) {
    // some catalogs (Groq) need a key; one provider failing must not stop the others
    const k = await q1('select secret_enc from provider_keys where provider=$1 order by id limit 1', [p.id]);
    const models = await p.listModels(k && decrypt(k.secret_enc)).catch((e) => (console.error('prices', p.id, e.message), []));
    for (const m of models) {
      await q(
        `insert into model_prices(provider,model,name,input_per_m,output_per_m,context_length,is_free,ref_model,updated_at)
         values($1,$2,$3,$4,$5,$6,$7,$8,now())
         on conflict(provider,model) do update set name=excluded.name, context_length=excluded.context_length,
           is_free=excluded.is_free, ref_model=excluded.ref_model, updated_at=now(),
           input_per_m = case when model_prices.override then model_prices.input_per_m else excluded.input_per_m end,
           output_per_m = case when model_prices.override then model_prices.output_per_m else excluded.output_per_m end`,
        [p.id, m.model, m.name, m.inputPerM, m.outputPerM, m.contextLength, m.isFree, m.refModel],
      );
      n++;
    }
  }
  return n;
}
