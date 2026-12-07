import { initializeApp } from 'firebase/app';
import { GoogleAuthProvider, getAuth } from 'firebase/auth';
import firebaseConfig from '../../../firebase-applet-config.json';

export const GOOGLE_FORMS_SCOPES = [
  'https://www.googleapis.com/auth/forms.body.readonly',
] as const;

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

export const googleFormsAuthProvider = new GoogleAuthProvider();
for (const scope of GOOGLE_FORMS_SCOPES) {
  googleFormsAuthProvider.addScope(scope);
}
