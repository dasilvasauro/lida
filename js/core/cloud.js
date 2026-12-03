// Firebase: login (Google e Microsoft), perfil, espaços e acesso ao cofre antigo (para importar).
//
// Modelo no Firestore:
//   profiles/{uid}                    { personal, shared, essentialPersonal, essentialShared }
//                                     Lida e Lida Essential usam campos e espaços completamente separados,
//                                     mesmo quando a pessoa entra com o mesmo e-mail.
//   spaces/{sid}                      dono, tipo (pessoal/compartilhado), nome, código de convite,
//                                     chave do espaço embrulhada pela senha
//   spaces/{sid}/members/{uid}        quem participa + último momento em que sincronizou
//   spaces/{sid}/records/{id}         { u, by, del, b, iv, ct, ts }  (conteúdo sempre cifrado)
//   users/{uid}/vault/*               cofre da versão anterior do Lida (só leitura, para importar)
//
// O SDK do Firebase é carregado sob demanda: sem conta conectada, o app nunca baixa nada da rede.
import { isNative, plugin, hasPlugin } from '../native.js';
import { isDesktop, googleIdToken, microsoftTokens } from '../desktop.js';
import { isEssential, profilePersonalField, profileSharedField } from '../edition.js';
import { setMicrosoftToken, clearMicrosoftCalendar } from './calendar.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';

let fb = null;
let cloudConfig = null;
let configError = '';

export async function loadConfig() {
  try {
    const m = await import('../firebase-config.js');
    cloudConfig = m.cloudConfig || m.default || null;
    if (!cloudConfig) configError = 'O arquivo js/firebase-config.js precisa exportar "cloudConfig".';
  } catch (e) {
    configError = `O arquivo js/firebase-config.js tem um erro: ${e?.message || e}`;
  }
}
export const getConfigError = () => configError;
export const cloudConfigured = () => !!(cloudConfig && cloudConfig.apiKey && !/^COLE/.test(cloudConfig.apiKey));

export async function loadFirebase() {
  if (fb) return fb;
  const [appM, A, F] = await Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`)]);
  const app = appM.initializeApp(cloudConfig);
  // No APK, sem o iframe de popup/redirect (não funciona em WebView); a sessão fica no IndexedDB.
  const auth = isNative() ? A.initializeAuth(app, { persistence: A.indexedDBLocalPersistence }) : A.getAuth(app);
  const db = F.getFirestore(app);
  fb = { app, auth, db, A, F };
  return fb;
}
export const firebase = () => fb;

export const B = (u8) => fb.F.Bytes.fromUint8Array(u8);
export const U = (b) => b.toUint8Array();
const wrapOut = (w) => ({ v: w.v, iter: w.iter, salt: B(w.salt), iv: B(w.iv), ct: B(w.ct) });
const wrapIn = (w) => ({ v: w.v, iter: w.iter, salt: U(w.salt), iv: U(w.iv), ct: U(w.ct) });
const code = () => [...crypto.getRandomValues(new Uint8Array(9))].map((x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join('');

/* ---------- Autenticação ---------- */
// O APK tem o login nativo? (o plugin só entra no APK quando o Firebase está configurado)
export const nativeGoogle = () => hasPlugin('FirebaseAuthentication');
// Dá para entrar com Google neste aparelho?
export const googleAvailable = () => cloudConfigured() && (!isNative() || nativeGoogle());
// Dá para entrar com Microsoft neste aparelho? (disponível no Lida Essential)
export const microsoftAvailable = () => isEssential() && cloudConfigured() && (!isNative() || nativeGoogle());
export const anyCloudAvailable = () => googleAvailable() || microsoftAvailable();

export function userProvider(user) {
  const ids = (user?.providerData || []).map((p) => p?.providerId).filter(Boolean);
  if (ids.includes('microsoft.com')) return 'microsoft';
  if (ids.includes('google.com')) return 'google';
  return null;
}

export async function currentUser() {
  const { auth, A } = await loadFirebase();
  if (!isNative() && !isDesktop()) {
    try {
      const res = await A.getRedirectResult(auth);
      if (res) {
        const cred = A.OAuthProvider.credentialFromResult(res);
        if (cred?.accessToken && userProvider(res.user) === 'microsoft') setMicrosoftToken(cred.accessToken);
      }
    } catch {
      /* sem redirect pendente */
    }
  }
  await auth.authStateReady();
  return auth.currentUser;
}

export async function signIn() {
  const { auth, A } = await loadFirebase();
  if (isNative()) {
    if (!nativeGoogle()) throw Object.assign(new Error('O login com Google não está disponível nesta versão do app.'), { code: 'auth/native-missing' });
    let r;
    try {
      r = await plugin('FirebaseAuthentication').signInWithGoogle({ useCredentialManager: true });
    } catch (e) {
      const msg = String(e?.message || e);
      if (/cancel/i.test(msg)) throw Object.assign(new Error(''), { code: 'auth/popup-closed-by-user' });
      throw Object.assign(new Error(`O Google recusou o login: ${msg}`), { code: 'auth/native-failed' });
    }
    const idToken = r?.credential?.idToken;
    if (!idToken) throw Object.assign(new Error('O Google não devolveu a credencial.'), { code: 'auth/no-token' });
    return (await A.signInWithCredential(auth, A.GoogleAuthProvider.credential(idToken))).user;
  }
  if (isDesktop()) {
    let idToken;
    try {
      idToken = await googleIdToken();
    } catch (e) {
      const msg = String(e?.message || e);
      if (/cancel/i.test(msg)) throw Object.assign(new Error(''), { code: 'auth/popup-closed-by-user' });
      throw Object.assign(new Error(msg), { code: 'auth/desktop-failed' });
    }
    return (await A.signInWithCredential(auth, A.GoogleAuthProvider.credential(idToken))).user;
  }
  const provider = new A.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    return (await A.signInWithPopup(auth, provider)).user;
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      await A.signInWithRedirect(auth, provider);
      return null;
    }
    throw e;
  }
}

export async function signInWithMicrosoft({ withCalendar = true } = {}) {
  const { auth, A } = await loadFirebase();
  const scopes = withCalendar ? ['User.Read', 'Calendars.Read'] : ['User.Read'];

  if (isNative()) {
    if (!nativeGoogle()) throw Object.assign(new Error('O login com Microsoft não está disponível nesta versão do app.'), { code: 'auth/native-missing' });
    let r;
    try {
      r = await plugin('FirebaseAuthentication').signInWithMicrosoft({ scopes, customParameters: [{ key: 'prompt', value: 'select_account' }] });
    } catch (e) {
      const msg = String(e?.message || e);
      if (/cancel/i.test(msg)) throw Object.assign(new Error(''), { code: 'auth/popup-closed-by-user' });
      throw Object.assign(new Error(`A Microsoft recusou o login: ${msg}`), { code: 'auth/native-failed' });
    }
    const idToken = r?.credential?.idToken;
    const accessToken = r?.credential?.accessToken;
    if (accessToken) setMicrosoftToken(accessToken);
    if (!idToken && !accessToken) throw Object.assign(new Error('A Microsoft não devolveu a credencial.'), { code: 'auth/no-token' });
    const provider = new A.OAuthProvider('microsoft.com');
    const cred = provider.credential({ idToken, accessToken });
    return (await A.signInWithCredential(auth, cred)).user;
  }

  if (isDesktop()) {
    let tok;
    try {
      tok = await microsoftTokens({ withCalendar });
    } catch (e) {
      const msg = String(e?.message || e);
      if (/cancel/i.test(msg)) throw Object.assign(new Error(''), { code: 'auth/popup-closed-by-user' });
      throw Object.assign(new Error(msg), { code: 'auth/desktop-failed' });
    }
    if (tok.accessToken) setMicrosoftToken(tok.accessToken, tok.expiresIn || 3500);
    const provider = new A.OAuthProvider('microsoft.com');
    const cred = provider.credential({ idToken: tok.idToken, accessToken: tok.accessToken });
    return (await A.signInWithCredential(auth, cred)).user;
  }

  const provider = new A.OAuthProvider('microsoft.com');
  provider.setCustomParameters({ prompt: 'select_account' });
  for (const s of scopes) provider.addScope(s);
  try {
    const res = await A.signInWithPopup(auth, provider);
    const cred = A.OAuthProvider.credentialFromResult(res);
    if (cred?.accessToken) setMicrosoftToken(cred.accessToken);
    return res.user;
  } catch (e) {
    if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
      await A.signInWithRedirect(auth, provider);
      return null;
    }
    throw e;
  }
}

// Renova apenas o token do Calendário Microsoft (útil na web após recarregar a página).
export async function reconnectMicrosoftCalendar() {
  if (isDesktop()) {
    const tok = await microsoftTokens({ withCalendar: true });
    if (tok?.accessToken) setMicrosoftToken(tok.accessToken, tok.expiresIn || 3500);
    return !!tok?.accessToken;
  }
  const { auth, A } = await loadFirebase();
  const provider = new A.OAuthProvider('microsoft.com');
  provider.setCustomParameters({ prompt: 'select_account' });
  provider.addScope('User.Read');
  provider.addScope('Calendars.Read');
  const res = await A.signInWithPopup(auth, provider);
  const cred = A.OAuthProvider.credentialFromResult(res);
  if (cred?.accessToken) setMicrosoftToken(cred.accessToken);
  return !!cred?.accessToken;
}

export function authErrorMessage(e) {
  if (!e || e.code === 'auth/popup-closed-by-user') return '';
  if (e.code === 'auth/account-exists-with-different-credential') {
    return 'Já existe uma conta cadastrada com este e-mail usando outro provedor (ex.: Google). Entre pelo provedor original ou use outro e-mail.';
  }
  if (e.code === 'auth/operation-not-allowed') {
    return 'O login com Microsoft ainda não foi ativado no Firebase Console deste projeto (Authentication > Método de login > Microsoft).';
  }
  if (e.code?.startsWith('auth/native') || e.code === 'auth/no-token' || e.code === 'auth/desktop-failed') return e.message;
  return e.message || 'Não foi possível entrar. Verifique a conexão e tente de novo.';
}

export async function signOut() {
  clearMicrosoftCalendar();
  if (nativeGoogle()) await plugin('FirebaseAuthentication').signOut().catch(() => {});
  if (!fb) return;
  await fb.A.signOut(fb.auth);
}

/* ---------- Perfil: quais espaços abrir (isolado entre Lida e Lida Essential) ---------- */
export async function getProfile(uid) {
  const { db, F } = await loadFirebase();
  const s = await F.getDoc(F.doc(db, 'profiles', uid));
  if (!s.exists()) return null;
  const d = s.data();
  return {
    personal: d[profilePersonalField()] || null,
    shared: d[profileSharedField()] || null,
  };
}
export async function setProfile(uid, fields) {
  const { db, F } = await loadFirebase();
  const mapped = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === 'personal') mapped[profilePersonalField()] = v;
    else if (k === 'shared') mapped[profileSharedField()] = v;
    else mapped[k] = v;
  }
  await F.setDoc(F.doc(db, 'profiles', uid), mapped, { merge: true });
}

/* ---------- Espaços ---------- */
export async function getSpace(sid) {
  const { db, F } = await loadFirebase();
  const s = await F.getDoc(F.doc(db, 'spaces', sid));
  if (!s.exists()) return null;
  const d = s.data();
  return { sid, owner: d.owner, kind: d.kind, name: d.name || '', joinCode: d.joinCode || null, wrap: wrapIn(d.wrap) };
}

// Espaço pessoal: só o dono participa, não tem código de convite.
export async function createSpace(sid, wrap, uid, { kind = 'personal', name = '' } = {}) {
  const { db, F } = await loadFirebase();
  const joinCode = code();
  await F.setDoc(F.doc(db, 'spaces', sid), { owner: uid, kind, name, joinCode: kind === 'shared' ? joinCode : null, wrap: wrapOut(wrap), createdAt: F.serverTimestamp() });
  await F.setDoc(F.doc(db, 'spaces', sid, 'members', uid), { code: kind === 'shared' ? joinCode : 'owner', joinedAt: F.serverTimestamp(), lastSync: F.serverTimestamp() });
  await setProfile(uid, { [kind]: sid });
  return { sid, joinCode: kind === 'shared' ? joinCode : null };
}

// Convite no formato "<sid>.<codigo>". A senha do espaço é combinada à parte, nunca vai no convite.
export async function joinSpace(invite, uid) {
  const { db, F } = await loadFirebase();
  const [sid, joinCode] = invite.trim().split('.');
  if (!sid || !joinCode) throw Object.assign(new Error('Convite inválido.'), { code: 'bad-invite' });
  try {
    await F.setDoc(F.doc(db, 'spaces', sid, 'members', uid), { code: joinCode, joinedAt: F.serverTimestamp(), lastSync: F.serverTimestamp() });
  } catch {
    throw Object.assign(new Error('Convite inválido ou expirado.'), { code: 'bad-invite' });
  }
  await setProfile(uid, { shared: sid });
  return getSpace(sid);
}

export async function rotateInvite(sid) {
  const { db, F } = await loadFirebase();
  const joinCode = code();
  await F.updateDoc(F.doc(db, 'spaces', sid), { joinCode });
  return joinCode;
}

export async function updateWrap(sid, wrap) {
  const { db, F } = await loadFirebase();
  await F.updateDoc(F.doc(db, 'spaces', sid), { wrap: wrapOut(wrap) });
}

export async function renameSpace(sid, name) {
  const { db, F } = await loadFirebase();
  await F.updateDoc(F.doc(db, 'spaces', sid), { name });
}

export async function listMembers(sid) {
  const { db, F } = await loadFirebase();
  const s = await F.getDocs(F.collection(db, 'spaces', sid, 'members'));
  return s.docs.map((d) => ({ uid: d.id, joinedAt: d.data().joinedAt?.toMillis?.() || 0, lastSync: d.data().lastSync?.toMillis?.() || 0 }));
}

export async function removeMember(sid, uid) {
  const { db, F } = await loadFirebase();
  await F.deleteDoc(F.doc(db, 'spaces', sid, 'members', uid));
}

export async function leaveShared(sid, uid) {
  const { db, F } = await loadFirebase();
  await F.deleteDoc(F.doc(db, 'spaces', sid, 'members', uid));
  await setProfile(uid, { shared: null });
}

/* ---------- Cofre da versão anterior (somente leitura) ---------- */
export async function legacyVault(uid) {
  if (isEssential()) return null;
  const { db, F } = await loadFirebase();
  const meta = await F.getDoc(F.doc(db, 'users', uid, 'vault', '_meta'));
  if (!meta.exists()) return null;
  const all = await F.getDocs(F.collection(db, 'users', uid, 'vault'));
  const shards = {};
  all.forEach((d) => {
    if (d.id !== '_meta') shards[d.id] = d.data();
  });
  return { meta: meta.data(), shards };
}
