import { useCallback, useState } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { LaunchIntro } from '@/components/brand/LaunchIntro';
import Routes from '@/routes';
import './App.css';
import { Toaster } from 'sonner';

function AppContent() {
  const { loading } = useAuth();
  const [intro, setIntro] = useState(true);
  const finishIntro = useCallback(() => setIntro(false), []);

  return (
    <>
      <div inert={intro} aria-hidden={intro || undefined}>
        {!loading && !intro && <Routes />}
        <Toaster />
      </div>
      {intro && <LaunchIntro ready={!loading} onDone={finishIntro} />}
    </>
  );
}

function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}

export default App;
