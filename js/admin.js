import * as store from './store.js';
import { uploadPhoto, measurePhotos } from './upload.js';
import { startConsole } from './console.js';

startConsole({ store, uploadPhoto, measurePhotos });
