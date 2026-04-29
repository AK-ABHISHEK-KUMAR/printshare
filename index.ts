/**
 * PrintShare — Cleanup Edge Function
 * Deletes expired files from storage and marks them as deleted in the DB.
 *
 * Deploy:
 *   supabase functions deploy cleanup-expired
 *
 * Schedule (Supabase Dashboard → Edge Functions → cleanup-expired → Schedule):
 *   Cron: "0 * * * *"  (every hour)
 *
 * Or call manually:
 *   curl -X POST https://<PROJECT_REF>.supabase.co/functions/v1/cleanup-expired \
 *     -H "Authorization: Bearer <ANON_KEY>"
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, // Service role for full access
    { auth: { persistSession: false } }
  );

  const bucketName = 'secure-files';
  const tableName  = 'shared_files';

  try {
    // 1. Find all expired, non-deleted files
    const { data: expiredFiles, error: fetchError } = await supabase
      .from(tableName)
      .select('id, storage_path, original_name, expires_at')
      .lt('expires_at', new Date().toISOString())
      .eq('is_deleted', false);

    if (fetchError) throw fetchError;

    if (!expiredFiles || expiredFiles.length === 0) {
      return new Response(
        JSON.stringify({ success: true, deleted: 0, message: 'No expired files found.' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`[cleanup] Found ${expiredFiles.length} expired file(s). Deleting…`);

    // 2. Delete from Supabase Storage
    const storagePaths = expiredFiles.map(f => f.storage_path);
    const { error: storageError } = await supabase.storage
      .from(bucketName)
      .remove(storagePaths);

    if (storageError) {
      console.warn('[cleanup] Storage deletion error (non-fatal):', storageError.message);
    }

    // 3. Mark as deleted in DB
    const fileIds = expiredFiles.map(f => f.id);
    const { error: dbError } = await supabase
      .from(tableName)
      .update({ is_deleted: true })
      .in('id', fileIds);

    if (dbError) throw dbError;

    console.log(`[cleanup] Successfully cleaned up ${expiredFiles.length} file(s).`);

    return new Response(
      JSON.stringify({
        success:  true,
        deleted:  expiredFiles.length,
        files:    expiredFiles.map(f => ({
          id:           f.id,
          name:         f.original_name,
          expired_at:   f.expires_at,
        })),
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[cleanup] Fatal error:', message);

    return new Response(
      JSON.stringify({ success: false, error: message }),
      {
        status:  500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }
});