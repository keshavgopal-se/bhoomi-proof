import { registerRootComponent } from 'expo';
// Defines the background sync task at module scope (Android WorkManager / iOS BGTaskScheduler).
import './src/lib/backgroundSync';
import App from './App';

registerRootComponent(App);
