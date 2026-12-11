const { createClient } = require("@supabase/supabase-js");

const clientOptions = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
};

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  clientOptions
);

/**
 * A throwaway client for calls that create a user session (signInWithPassword,
 * signUp). Never call those on the shared client above: supabase-js keeps the
 * resulting session in memory, after which every query the backend makes runs
 * as that user instead of the service role, and once the access token expires
 * the shared client refreshes it with the very refresh token the player's
 * browser holds. Refresh tokens are single-use, so the browser's copy is then
 * revoked and the player is silently signed out.
 */
function createSessionClient() {
  return createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, clientOptions);
}

module.exports = supabase;
module.exports.createSessionClient = createSessionClient;
