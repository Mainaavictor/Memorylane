import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useParams} from 'react-router-dom';
import {createClient, type Session, type SupabaseClient} from '@supabase/supabase-js';
import {QRCodeCanvas} from 'qrcode.react';
import './index.css';

type Album = {
  id: string;
  title: string;
  description: string;
  category: string;
  event_date: string;
  upload_deadline: string;
  invite_token: string;
  created_at: string;
  retention_days: number | null;
};

type Photo = {
  id: string;
  album_id: string;
  contributor: string;
  contributor_name: string | null;
  created_at: string;
  file_name: string;
  file_type: string;
  file_size: number;
  path: string;
  url: string;
};

type InviteAlbum = Pick<Album, 'title' | 'description' | 'upload_deadline'>;
type InviteResponse = {album: InviteAlbum; photos: Photo[]};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  || import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
const db: SupabaseClient | null = supabaseUrl && supabasePublishableKey
  ? createClient(supabaseUrl, supabasePublishableKey)
  : null;
const setupMessage = 'Connect a Supabase project to enable shared albums. See README.md for setup steps.';
const maxPhotoSize = 10 * 1024 * 1024;
const isOpen = (album: Pick<Album, 'upload_deadline'>) => Date.parse(album.upload_deadline) > Date.now();
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

function getClient(): SupabaseClient {
  if (!db) throw new Error(setupMessage);
  return db;
}

async function functionError(error: {message: string; context?: unknown}): Promise<string> {
  if (error.context instanceof Response) {
    const body = await error.context.text();
    if (body) {
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string') {
          return parsed.error;
        }
      } catch {
        return body;
      }
      return body;
    }
  }
  return error.message;
}

async function imageType(file: File): Promise<string> {
  if (file.size > maxPhotoSize) throw new Error(`${file.name} is larger than 10 MB.`);
  const signature = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff) return 'image/jpeg';
  if (signature[0] === 0x89 && signature[1] === 0x50 && signature[2] === 0x4e && signature[3] === 0x47) return 'image/png';
  if (String.fromCharCode(...signature.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...signature.slice(8, 12)) === 'WEBP') return 'image/webp';
  throw new Error(`${file.name} is not a JPEG, PNG or WebP image.`);
}

function downloadName(name: string) {
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_') || 'memorylane-photo';
}

function displayContributor(contributor: string) {
  const atIndex = contributor.lastIndexOf('@');
  return atIndex > 0
    ? `${contributor[0]}***${contributor.slice(atIndex)}`
    : contributor;
}

function photoContributor(photo: Photo) {
  return photo.contributor_name || displayContributor(photo.contributor);
}

function inviteTokenFromInput(value: string) {
  const input = value.trim();
  if (/^[a-f0-9]{32}$/i.test(input)) return input;
  try {
    return new URL(input, window.location.origin).pathname.match(/^\/invite\/([a-f0-9]{32})\/?$/i)?.[1] ?? null;
  } catch {
    return null;
  }
}

async function ownerPhotos(albumId: string): Promise<Photo[]> {
  const client = getClient();
  const {data, error} = await client.from('photos')
    .select('id,album_id,contributor,contributor_name,created_at,file_name,file_type,file_size,path')
    .eq('album_id', albumId)
    .order('created_at', {ascending: false});
  if (error) throw error;

  const rows = data ?? [];
  return Promise.all(rows.map(async (photo: Omit<Photo, 'url'>) => {
    const {data: signed, error: signedError} = await client.storage.from('photos').createSignedUrl(photo.path, 3600);
    if (signedError) throw signedError;
    if (!signed?.signedUrl) throw new Error(`Could not create a download link for ${photo.file_name}.`);
    return {...photo, url: signed.signedUrl};
  }));
}

function PhotoCard({photo, onSelect}: {photo: Photo; onSelect: () => void}) {
  return <figure className="card space-y-2">
    <button type="button" className="block w-full text-left" aria-label={`Preview photo by ${photoContributor(photo)}`} onClick={onSelect}>
      <img src={photo.url} alt={`Photo by ${photoContributor(photo)}`} className="aspect-square w-full rounded-xl object-cover"/>
    </button>
    <figcaption className="text-sm">{photoContributor(photo)}</figcaption>
  </figure>;
}

type PhotoGroup = {key: string; name: string; photos: Photo[]};

function PhotoGroupCard({group, onSelect}: {group: PhotoGroup; onSelect: () => void}) {
  const photo = group.photos[0];
  const countLabel = `${group.photos.length} ${group.photos.length === 1 ? 'photo' : 'photos'}`;

  return <figure className="card space-y-2">
    <button type="button" className="block w-full text-left" aria-label={`View ${countLabel} by ${group.name}`} onClick={onSelect}>
      <span className="relative block">
        <img src={photo.url} alt={`Photo by ${group.name}`} className="aspect-square w-full rounded-xl object-cover"/>
        <span className="absolute bottom-2 left-2 rounded-full bg-black/75 px-2 py-1 text-xs text-white">{countLabel}</span>
      </span>
    </button>
    <figcaption className="text-sm">{group.name}</figcaption>
  </figure>;
}

function PhotoPreview({photo, onBack, onDelete}: {
  photo: Photo;
  onBack: () => void;
  onDelete?: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const [message, setMessage] = useState('');

  async function download() {
    setDownloading(true);
    setMessage('');
    try {
      const response = await fetch(photo.url);
      if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}). Refresh the album and try again.`);
      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = downloadName(photo.file_name);
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setDownloading(false);
    }
  }

  return <section className="space-y-3">
    <button className="underline" onClick={onBack}>Back to photos</button>
    <figure className="card space-y-3">
      <img src={photo.url} alt={`Photo by ${photoContributor(photo)}`} className="max-h-[70vh] w-full rounded-xl object-contain"/>
      <figcaption className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span>{photoContributor(photo)}</span>
        <span className="flex gap-4">
          <button className="underline" disabled={downloading} onClick={download}>{downloading ? 'Preparing…' : 'Download'}</button>
          {onDelete && <button className="underline" onClick={onDelete}>Delete</button>}
        </span>
      </figcaption>
      {message && <p role="alert" className="text-sm">{message}</p>}
    </figure>
  </section>;
}

function PhotoGallery({photos, onDelete, title, emptyMessage, onRefresh, refreshLabel}: {
  photos: Photo[];
  onDelete?: (photo: Photo) => void;
  title: string;
  emptyMessage: string;
  onRefresh: () => void;
  refreshLabel: string;
}) {
  const [selectedGroupKey, setSelectedGroupKey] = useState<string>();
  const [selectedPhotoId, setSelectedPhotoId] = useState<string>();
  const groups = new Map<string, PhotoGroup>();
  for (const photo of photos) {
    const name = photo.contributor_name?.trim().replace(/\s+/g, ' ');
    const key = name
      ? `name:${name.toLowerCase()}`
      : `email:${photo.contributor.trim().toLowerCase()}`;
    const group = groups.get(key);
    if (group) {
      group.photos.push(photo);
    } else {
      groups.set(key, {key, name: photoContributor(photo), photos: [photo]});
    }
  }
  const photoGroups = Array.from(groups.values());
  const selectedGroup = photoGroups.find(group => group.key === selectedGroupKey);
  const selectedPhoto = selectedGroup?.photos.find(photo => photo.id === selectedPhotoId);

  if (selectedPhoto) {
    return <PhotoPreview
      photo={selectedPhoto}
      onBack={() => setSelectedPhotoId(undefined)}
      onDelete={onDelete ? () => {
        setSelectedPhotoId(undefined);
        onDelete(selectedPhoto);
      } : undefined}
    />;
  }

  if (selectedGroup) {
    return <section className="space-y-3">
      <button className="underline" onClick={() => setSelectedGroupKey(undefined)}>Back to shared photos</button>
      <h2 className="text-2xl">Photos by {selectedGroup.name}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {selectedGroup.photos.map(photo =>
          <PhotoCard key={photo.id} photo={photo} onSelect={() => setSelectedPhotoId(photo.id)}/>)}
      </div>
    </section>;
  }

  return <section>
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-2xl">{title}</h2>
      <button className="underline" onClick={onRefresh}>{refreshLabel}</button>
    </div>
    {photos.length === 0 ? <p>{emptyMessage}</p>
      : <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photoGroups.map(group =>
          <PhotoGroupCard key={group.key} group={group} onSelect={() => setSelectedGroupKey(group.key)}/>)}
      </div>}
  </section>;
}

function fields(event: FormEvent<HTMLFormElement>) {
  return Object.fromEntries(new FormData(event.currentTarget).entries()) as Record<string, string>;
}

function BackendNotice() {
  return <section className="card my-6 space-y-2" role="status">
    <h2 className="text-xl">Connect shared storage</h2>
    <p>{setupMessage}</p>
    <p>Copy <code>.env.example</code> to <code>.env</code>, add your Supabase project URL and publishable/anon key, then restart the dev server.</p>
  </section>;
}

function Home() {
  const navigate = useNavigate();
  const [joinMessage, setJoinMessage] = useState('');

  function joinInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = inviteTokenFromInput(fields(event).invite);
    if (!token) {
      setJoinMessage('Enter a valid invite link or invitation code.');
      return;
    }
    navigate(`/invite/${token}`);
  }

  return <>
    {!db && <BackendNotice/>}
    <section className="home-hero grid gap-8 py-8 md:grid-cols-2 md:items-center md:gap-4 md:py-12">
    <div className="home-copy">
      <p className="home-eyebrow">A little space for big memories</p>
      <h1 className="home-title">Every moment.<br/>Every perspective.<br/><span>One shared memory.</span></h1>
      <p className="my-6 text-lg">Scan an album QR code or enter an invitation below to view and share photos. No account is needed to join. Create an account only if you want to organize albums.</p>
      <section className="card max-w-md space-y-3">
        <h2 className="text-xl">Join a shared album</h2>
        <form onSubmit={joinInvite} className="space-y-3">
          <input name="invite" placeholder="Paste an invite link or code" autoComplete="url" required/>
          <button className="btn">Open album</button>
        </form>
        <p role="status">{joinMessage}</p>
      </section>
      <p className="mt-4"><Link className="underline" to="/dashboard">Create your own album</Link></p>
      <p className="home-local-note">{db ? 'Albums and photos are stored in shared cloud storage.' : 'Connect Supabase to enable shared albums.'}</p>
    </div>
    <div className="home-art" aria-hidden="true">
      <span className="home-sparkle home-sparkle-one">✦</span>
      <span className="home-sparkle home-sparkle-two">✦</span>
      <span className="home-orbit"/>
      <div className="home-polaroid home-polaroid-back">
        <div className="home-photo home-photo-sunset"/>
        <p>the sunny days</p>
      </div>
      <div className="home-polaroid home-polaroid-front">
        <div className="home-photo home-photo-garden"/>
        <p>together is lovely</p>
      </div>
      <div className="home-sticker">keep<br/>this day</div>
      <span className="home-flower">✿</span>
    </div>
    </section>
  </>;
}

function Auth() {
  const [register, setRegister] = useState(false);
  const [message, setMessage] = useState('');

  if (!db) return <BackendNotice/>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = fields(event);
    try {
      const client = getClient();
      const credentials = {email: values.email, password: values.password};
      const {data, error} = register
        ? await client.auth.signUp({
          ...credentials,
          options: {emailRedirectTo: new URL('/dashboard', window.location.origin).toString()},
        })
        : await client.auth.signInWithPassword(credentials);
      if (error) throw error;
      if (!register && !data.session) throw new Error('Sign-in did not create an active session.');
      setMessage(data.session
        ? 'You are signed in.'
        : 'Check your email to verify your account. You will be signed in automatically after verification.');
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  return <form onSubmit={submit} className="card mx-auto max-w-sm space-y-3">
    <h1 className="text-2xl">{register ? 'Create account' : 'Log in'}</h1>
    <input name="email" type="email" placeholder="Email" autoComplete="email" required/>
    <input name="password" type="password" placeholder="Password (8+ characters)" minLength={8}
      autoComplete={register ? 'new-password' : 'current-password'} required/>
    <button className="btn">{register ? 'Register' : 'Log in'}</button>
    <p role="status">{message}</p>
    <button type="button" className="underline" onClick={() => setRegister(!register)}>
      {register ? 'I have an account' : 'I need an account'}
    </button>
  </form>;
}

function Dashboard() {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('Loading albums…');
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const {data, error} = await getClient().from('albums').select('*').order('created_at', {ascending: false});
        if (error) throw error;
        if (active) {
          setAlbums(data ?? []);
          setMessage(data?.length ? '' : 'No albums yet. Create your first one below.');
        }
      } catch (error) {
        if (active) setMessage(errorMessage(error));
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  async function createAlbum(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = fields(event);
    try {
      const client = getClient();
      const {data: {user}, error: authError} = await client.auth.getUser();
      if (authError) throw authError;
      if (!user) throw new Error('Your session has expired. Log in again before creating an album.');
      const {data, error} = await client.from('albums').insert({
        owner_id: user.id,
        title: values.title.trim(),
        description: values.description.trim(),
        category: values.category,
        event_date: values.event_date,
        upload_deadline: new Date(values.deadline).toISOString(),
        retention_days: values.retention ? Number(values.retention) : null,
        invite_token: crypto.randomUUID().replaceAll('-', ''),
      }).select('id').single();
      if (error) throw error;
      navigate(`/albums/${data.id}`);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  return <div className="space-y-6">
    <h1 className="text-3xl">Your albums</h1>
    <input placeholder="Search albums" value={query} onChange={event => setQuery(event.target.value)}/>
    <p role="status">{message}</p>
    <div className="grid gap-3 sm:grid-cols-2">
      {albums.filter(album => album.title.toLowerCase().includes(query.toLowerCase())).map(album =>
        <Link key={album.id} to={`/albums/${album.id}`} className="card">
          <h2 className="text-xl">{album.title}</h2>
          <p>{album.category}, {album.event_date}. {isOpen(album) ? 'Uploads open' : 'Uploads closed'}</p>
        </Link>)}
    </div>
    <form onSubmit={createAlbum} className="card space-y-3">
      <h2 className="text-2xl">New album</h2>
      <input name="title" placeholder="Title" maxLength={100} required/>
      <textarea name="description" placeholder="Description" maxLength={1000}/>
      <select name="category">{['Family', 'Travel', 'Wedding', 'Birthday', 'Graduation', 'Corporate', 'Community', 'Other'].map(category =>
        <option key={category}>{category}</option>)}</select>
      <label className="block">Event date<input name="event_date" type="date" required/></label>
      <label className="block">Upload deadline<input name="deadline" type="datetime-local" required/></label>
      <label className="block">Keep photos for<select name="retention">
        <option value="30">30 days</option><option value="180">6 months</option><option value="365">1 year</option>
        <option value="1095">3 years</option><option value="1825">5 years</option><option value="">Permanently</option>
      </select></label>
      <button className="btn">Create album</button>
    </form>
  </div>;
}

function AlbumPage() {
  const {id} = useParams();
  const [album, setAlbum] = useState<Album>();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [message, setMessage] = useState('');
  const [refresh, setRefresh] = useState(0);
  const qrContainer = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const {data, error} = await getClient().from('albums').select('*').eq('id', id).single();
        if (error) throw error;
        const savedPhotos = await ownerPhotos(data.id);
        if (active) {
          setAlbum(data);
          setPhotos(savedPhotos);
          setMessage('');
        }
      } catch (error) {
        if (active) setMessage(errorMessage(error));
      }
    }
    void load();
    return () => { active = false; };
  }, [id, refresh]);

  if (!album) return <p role="status">{message || 'Loading album…'}</p>;
  const currentAlbum = album;
  const inviteUrl = `${location.origin}/invite/${currentAlbum.invite_token}`;

  async function updateAlbum(patch: Partial<Album>) {
    try {
      const {data, error} = await getClient().from('albums').update(patch).eq('id', currentAlbum.id).select('*').single();
      if (error) throw error;
      setAlbum(data);
      setMessage('Saved.');
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function deleteAlbum() {
    if (!window.confirm(`Delete "${currentAlbum.title}" and all its photos?`)) return;
    try {
      const client = getClient();
      const {data: storedPhotos, error: photoError} = await client.from('photos').select('path').eq('album_id', currentAlbum.id);
      if (photoError) throw photoError;
      const paths = (storedPhotos ?? []).map((photo: {path: string}) => photo.path);
      if (paths.length) {
        const {error: storageError} = await client.storage.from('photos').remove(paths);
        if (storageError) throw storageError;
      }
      const {error} = await client.from('albums').delete().eq('id', currentAlbum.id);
      if (error) throw error;
      navigate('/dashboard');
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  async function deletePhoto(photo: Photo) {
    try {
      const client = getClient();
      const {error: storageError} = await client.storage.from('photos').remove([photo.path]);
      if (storageError) throw storageError;
      const {error} = await client.from('photos').delete().eq('id', photo.id);
      if (error) throw error;
      setRefresh(value => value + 1);
      setMessage('Photo deleted.');
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  function downloadQr() {
    const canvas = qrContainer.current?.querySelector('canvas');
    if (!canvas) {
      setMessage('Could not create the QR code.');
      return;
    }
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = 'memorylane-qr.png';
    link.click();
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setMessage('Invite link copied.');
    } catch (error) {
      setMessage(errorMessage(error));
    }
  }

  return <div className="space-y-5">
    <h1 className="text-3xl">{album.title}</h1>
    <p>{album.description}</p>
    <div className="card flex flex-wrap items-center gap-4">
      <div ref={qrContainer}><QRCodeCanvas value={inviteUrl} size={160} marginSize={2}/></div>
      <div className="space-y-2">
        <p>Uploads {isOpen(album) ? 'close' : 'closed'} {new Date(album.upload_deadline).toLocaleString()}</p>
        <p>{photos.length} {photos.length === 1 ? 'photo' : 'photos'} in this shared album.</p>
        <div className="flex flex-wrap gap-2">
          <button className="btn" onClick={copyInvite}>Copy link</button>
          <button className="btn" onClick={downloadQr}>Download QR</button>
          <Link className="btn" to={`/invite/${album.invite_token}`}>Open invite</Link>
          <button className="btn" onClick={() => void updateAlbum({invite_token: crypto.randomUUID().replaceAll('-', '')})}>New link</button>
          <button className="btn" onClick={() => void updateAlbum({
            upload_deadline: new Date(Math.max(Date.now(), Date.parse(album.upload_deadline)) + 7 * 864e5).toISOString(),
          })}>Extend 7 days</button>
          <button className="btn" onClick={() => void deleteAlbum()}>Delete album</button>
        </div>
        <p role="status">{message}</p>
      </div>
    </div>
    <PhotoGallery
      photos={photos}
      onDelete={deletePhoto}
      title="Photos"
      emptyMessage="No photos yet. Share the QR code to collect some."
      onRefresh={() => setRefresh(value => value + 1)}
      refreshLabel="Refresh"
    />
  </div>;
}

function Invite() {
  const {token} = useParams();
  const [album, setAlbum] = useState<InviteAlbum>();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const client = getClient();
        const {data, error} = await client.functions.invoke<InviteResponse>('guest', {
          body: {action: 'list', token},
        });
        if (error) throw new Error(await functionError(error));
        if (!data?.album) throw new Error('This invitation link is not valid.');
        if (active) {
          setAlbum(data.album);
          setPhotos(data.photos);
          setMessage('');
        }
      } catch (error) {
        if (active) setMessage(errorMessage(error));
      }
    }
    void load();
    return () => { active = false; };
  }, [token, refresh]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = fields(event);
    if (!files.length) return;
    setBusy(true);
    const failed: File[] = [];
    let reason = '';
    try {
      if (!album || !token) throw new Error('This invitation link is not valid.');
      if (!isOpen(album)) throw new Error('Uploads are closed for this album.');
      const name = String(values.name ?? '').trim();
      if (!name || name.length > 100) {
        throw new Error('Enter your name (up to 100 characters).');
      }
      const email = String(values.email ?? '').trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('Enter a valid email address.');
      }
      for (const [index, file] of files.entries()) {
        setMessage(`Uploading ${index + 1} of ${files.length}…`);
        try {
          const type = await imageType(file);
          const form = new FormData();
          form.set('action', 'upload');
          form.set('token', token);
          form.set('name', name);
          form.set('email', email);
          form.set('file', new File([file], file.name, {type}));
          const {error} = await getClient().functions.invoke('guest', {body: form});
          if (error) throw new Error(await functionError(error));
        } catch (error) {
          failed.push(file);
          reason = errorMessage(error);
        }
      }
      setFiles(failed);
      setRefresh(value => value + 1);
      setMessage(failed.length ? `${failed.length} photo(s) could not be uploaded: ${reason}` : 'Photos added. Thank you!');
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  if (!db) return <BackendNotice/>;
  if (!album) return <p role="status">{message || 'Loading invite…'}</p>;

  return <div className="space-y-5">
    <section className="card mx-auto max-w-md space-y-3">
      <h1 className="text-3xl">{album.title}</h1>
      <p>{album.description}</p>
      {isOpen(album) ? <form onSubmit={upload} className="space-y-3">
        <p>Add photos before {new Date(album.upload_deadline).toLocaleString()}.</p>
        <input name="name" type="text" placeholder="Your name" autoComplete="name" maxLength={100} required/>
        <input name="email" type="email" placeholder="Your email address" autoComplete="email" maxLength={254} required/>
        <p className="text-sm">No account is needed. Your name appears in the shared gallery. Your email is masked from gallery viewers and is not verified.</p>
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy}
          onChange={event => {
            const input = event.currentTarget;
            const selectedFiles = Array.from(input.files ?? []);
            setFiles(current => [...current, ...selectedFiles]);
            input.value = '';
          }}/>
        {files.length > 0 && <ul className="list-inside list-disc">{files.map((file, index) =>
          <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2">
            <span>{file.name} ({Math.ceil(file.size / 1024)} KB)</span>
            <button type="button" className="underline" disabled={busy}
              onClick={() => setFiles(current => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</button>
          </li>)}</ul>}
        <button className="btn" disabled={busy || !files.length}>{busy ? 'Uploading…' : 'Add photos'}</button>
      </form> : <p>Uploads are closed.</p>}
      <p role="status">{message}</p>
      <p className="text-sm">Anyone with this invite link can view and download the shared photos.</p>
    </section>
    <PhotoGallery
      photos={photos}
      title="Shared photos"
      emptyMessage="No photos yet. Add the first one above."
      onRefresh={() => setRefresh(value => value + 1)}
      refreshLabel="Refresh photos"
    />
  </div>;
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(!db);
  const [authMessage, setAuthMessage] = useState('');

  useEffect(() => {
    if (!db) return;
    let active = true;
    const {data: {subscription}} = db.auth.onAuthStateChange((_event, currentSession) => {
      if (active) {
        setSession(currentSession);
        setAuthReady(true);
      }
    });
    db.auth.getSession().then(({data, error}) => {
      if (!active) return;
      if (error) setAuthMessage(error.message);
      setSession(data.session);
      setAuthReady(true);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  async function signOut() {
    try {
      const {error} = await getClient().auth.signOut();
      if (error) throw error;
    } catch (error) {
      setAuthMessage(errorMessage(error));
    }
  }

  function requireAuth(element: ReactNode) {
    if (!db) return <BackendNotice/>;
    if (!authReady) return <p>Loading account…</p>;
    return session ? element : <Navigate to="/login" replace/>;
  }

  return <BrowserRouter>
    <main className="app-shell mx-auto max-w-5xl p-5 sm:p-8">
      <nav className="mb-8 flex justify-between">
        <Link to="/" className="text-xl font-serif">MemoryLane</Link>
        {session
          ? <span className="space-x-4"><Link to="/dashboard">Albums</Link><button onClick={signOut}>Log out</button></span>
          : <Link to="/login">Organizer sign in</Link>}
      </nav>
      {authMessage && <p role="alert">{authMessage}</p>}
      <Routes>
        <Route path="/" element={<Home/>}/>
        <Route path="/login" element={session ? <Navigate to="/dashboard" replace/> : <Auth/>}/>
        <Route path="/dashboard" element={requireAuth(<Dashboard/>)}/>
        <Route path="/albums/:id" element={requireAuth(<AlbumPage/>)}/>
        <Route path="/invite/:token" element={<Invite/>}/>
        <Route path="*" element={<Navigate to="/" replace/>}/>
      </Routes>
    </main>
  </BrowserRouter>;
}

createRoot(document.getElementById('root')!).render(<App/>);
