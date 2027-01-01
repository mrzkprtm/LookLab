import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

// No StrictMode: its double-mount would lose the viewer's WebGL context.
createRoot(document.getElementById('root')!).render(<App />)
