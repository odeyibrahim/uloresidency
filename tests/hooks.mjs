export async function resolve(spec, ctx, next) {
  if (spec === '@supabase/supabase-js') return { url: new URL('./stub-supabase.mjs', import.meta.url).href, shortCircuit: true };
  return next(spec, ctx);
}
