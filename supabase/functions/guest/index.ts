import {createClient} from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const maxPhotoSize = 10 * 1024 * 1024;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {...corsHeaders, 'Content-Type': 'application/json'},
});

function isInviteToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value);
}

function imageType(bytes: Uint8Array): string | null {
  const header = String.fromCharCode(...bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (header.startsWith('\x89PNG')) return 'image/png';
  if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function displayContributor(contributor: string): string {
  const atIndex = contributor.lastIndexOf('@');
  return atIndex > 0
    ? `${contributor[0]}***${contributor.slice(atIndex)}`
    : contributor;
}

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response('ok', {headers: corsHeaders});
  if (request.method !== 'POST') return reply({error: 'Method not allowed.'}, 405);

  const projectUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!projectUrl || !serviceKey) {
    console.error('SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is not configured.');
    return reply({error: 'Photo service is not configured.'}, 500);
  }

  const admin = createClient(projectUrl, serviceKey);
  try {
    if (request.headers.get('content-type')?.includes('application/json')) {
      const payload: unknown = await request.json();
      if (!payload || typeof payload !== 'object' || !('action' in payload) || !('token' in payload)) {
        return reply({error: 'Invalid request.'}, 400);
      }
      const {action, token} = payload;
      if (action !== 'list' || !isInviteToken(token)) return reply({error: 'Invalid invitation link.'}, 400);

      const {data: album, error: albumError} = await admin.from('albums')
        .select('id,title,description,upload_deadline')
        .eq('invite_token', token)
        .maybeSingle();
      if (albumError) {
        console.error('Could not look up invited album:', albumError.message);
        return reply({error: 'Could not load this album.'}, 500);
      }
      if (!album) return reply({error: 'This invitation link is not valid.'}, 404);

      const {data: photos, error: photosError} = await admin.from('photos')
        .select('id,album_id,contributor,contributor_name,created_at,file_name,file_type,file_size,path')
        .eq('album_id', album.id)
        .order('created_at', {ascending: false});
      if (photosError) {
        console.error('Could not list invited album photos:', photosError.message);
        return reply({error: 'Could not load album photos.'}, 500);
      }

      const sharedPhotos = await Promise.all((photos ?? []).map(async photo => {
        const {data, error} = await admin.storage.from('photos').createSignedUrl(photo.path, 3600);
        if (error) throw error;
        if (!data?.signedUrl) throw new Error(`No download URL for ${photo.path}.`);
        return {...photo, contributor: displayContributor(photo.contributor), url: data.signedUrl};
      }));
      return reply({album, photos: sharedPhotos});
    }

    if (!request.headers.get('content-type')?.includes('multipart/form-data')) {
      return reply({error: 'Upload must use a multipart form.'}, 400);
    }
    const form = await request.formData();
    const token = form.get('token');
    const contributorName = String(form.get('name') ?? '').trim();
    const contributor = String(form.get('email') ?? '').trim().toLowerCase();
    const file = form.get('file');
    if (form.get('action') !== 'upload' || !isInviteToken(token)) {
      return reply({error: 'Invalid invitation link.'}, 400);
    }
    if (!contributorName || contributorName.length > 100) {
      return reply({error: 'Enter your name (up to 100 characters).'}, 400);
    }
    if (contributor.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contributor)) {
      return reply({error: 'Enter a valid email address.'}, 400);
    }
    if (!(file instanceof File) || file.size < 1 || file.size > maxPhotoSize) {
      return reply({error: 'Add an image under 10 MB.'}, 400);
    }

    const {data: album, error: albumError} = await admin.from('albums')
      .select('id,upload_deadline')
      .eq('invite_token', token)
      .maybeSingle();
    if (albumError) {
      console.error('Could not look up upload album:', albumError.message);
      return reply({error: 'Could not verify this invitation.'}, 500);
    }
    if (!album || new Date(album.upload_deadline).getTime() <= Date.now()) {
      return reply({error: 'This invitation is invalid or uploads are closed.'}, 403);
    }

    const {count, error: countError} = await admin.from('photos')
      .select('id', {count: 'exact', head: true})
      .eq('album_id', album.id)
      .gt('created_at', new Date(Date.now() - 60_000).toISOString());
    if (countError) {
      console.error('Could not check album upload rate:', countError.message);
      return reply({error: 'Could not verify upload limits.'}, 500);
    }
    if ((count ?? 0) >= 30) return reply({error: 'Too many uploads. Wait a minute and try again.'}, 429);

    const type = imageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
    if (!type) return reply({error: 'Only JPEG, PNG or WebP images are allowed.'}, 400);

    const extension = type.split('/')[1];
    const path = `${album.id}/${crypto.randomUUID()}.${extension}`;
    const {error: uploadError} = await admin.storage.from('photos').upload(path, file, {
      contentType: type,
      upsert: false,
    });
    if (uploadError) {
      console.error('Photo storage upload failed:', uploadError.message);
      return reply({error: 'Photo upload failed.'}, 500);
    }

    const {error: insertError} = await admin.from('photos').insert({
      album_id: album.id,
      contributor,
      contributor_name: contributorName,
      file_name: file.name.slice(0, 255) || `photo.${extension}`,
      path,
      file_type: type,
      file_size: file.size,
    });
    if (insertError) {
      const {error: cleanupError} = await admin.storage.from('photos').remove([path]);
      if (cleanupError) console.error('Could not clean up an unindexed photo:', cleanupError.message);
      console.error('Could not save photo metadata:', insertError.message);
      return reply({error: 'Photo upload failed while saving album details.'}, 500);
    }

    return reply({message: 'Photo added.'}, 201);
  } catch (error) {
    console.error('Guest photo request failed:', error);
    return reply({error: 'Could not process this photo request.'}, 400);
  }
});
