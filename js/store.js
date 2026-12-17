// 所有 Firebase 存取都在這裡
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js";
import {
    getFirestore, collection, doc, getDoc, getDocsFromServer, query, orderBy,
    addDoc, updateDoc, deleteDoc, writeBatch, runTransaction, arrayUnion, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";
import { firebaseConfig, mergePhotos } from './config.js';

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const rows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));
const read = async ref => { const snap = await getDoc(ref); return snap.exists() ? snap.data() : null; };
const siteRef = slug => doc(db, 'sites', slug);
const albumsRef = slug => collection(db, 'sites', slug, 'albums');
const albumRef = (slug, id) => doc(db, 'sites', slug, 'albums', id);

/* 公開資料。清單一定要問伺服器：離線時 getDocs 會回傳空的，看起來像照片全部不見 */

export const getSite = slug => read(siteRef(slug));
export const getAlbums = async slug => rows(await getDocsFromServer(albumsRef(slug)));
export const getLegacyPhotos = async () => rows(await getDocsFromServer(query(collection(db, 'photos'), orderBy('timestamp', 'desc'))));

/* 登入（公開頁面用不到，所以需要時才載入） */

const auth = () => import("https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js");
export async function onUser(callback) {
    const { getAuth, onAuthStateChanged } = await auth();
    onAuthStateChanged(getAuth(app), callback);
}
export async function login() {
    const { getAuth, signInWithPopup, GoogleAuthProvider } = await auth();
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithPopup(getAuth(app), provider);
}
export async function logout() {
    const { getAuth, signOut } = await auth();
    await signOut(getAuth(app));
}

/* 後台 */

export const getInvite = email => read(doc(db, 'invites', email.toLowerCase()));
export const getUploadKey = async () => (await read(doc(db, 'settings', 'upload')))?.imgbbKey;
export const getMySlug = async uid => (await read(doc(db, 'users', uid)))?.slug || null;

// 帳號、網站和第一批相簿一起寫入，全部成功或全部不寫。每個人只會有一個網站
export async function createSite(uid, slug, site, albums = []) {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid), { slug });
    batch.set(siteRef(slug), { ...site, owner: uid, updatedAt: serverTimestamp() });
    for (const album of albums) batch.set(doc(albumsRef(slug)), album);
    await batch.commit();
}
export const saveSite = (slug, site) => updateDoc(siteRef(slug), { ...site, updatedAt: serverTimestamp() });

export const addAlbum = async (slug, album) => (await addDoc(albumsRef(slug), album)).id;
export const saveAlbum = (slug, id, patch) => updateDoc(albumRef(slug, id), patch);
export const savePhotos = (slug, id, before, after) => runTransaction(db, async tx => {
    const ref = albumRef(slug, id);
    const photos = mergePhotos((await tx.get(ref)).data()?.photos || [], before, after);
    tx.update(ref, { photos });
    return photos;
});
export const addPhoto = (slug, id, photo) => updateDoc(albumRef(slug, id), { photos: arrayUnion(photo) });
export const deleteAlbum = (slug, id) => deleteDoc(albumRef(slug, id));
export async function saveOrder(slug, albums) {
    const batch = writeBatch(db);
    for (const { id, order } of albums) batch.update(albumRef(slug, id), { order });
    await batch.commit();
}
