import { useEffect, useState } from 'react';
import { DialoguePage } from './pages/DialoguePage';
import { SingleVoicePage } from './pages/SingleVoicePage';

type WorkbenchPage = 'single' | 'dialogue';

function readPageFromLocation(): WorkbenchPage {
  if (typeof window === 'undefined') {
    return 'single';
  }
  const hash = window.location.hash.toLowerCase();
  const pathname = window.location.pathname.toLowerCase();
  if (hash === '#/dialogue' || pathname === '/dialogue') {
    return 'dialogue';
  }
  return 'single';
}

export default function App() {
  const [page, setPage] = useState<WorkbenchPage>(readPageFromLocation);

  useEffect(() => {
    const syncFromLocation = () => {
      setPage(readPageFromLocation());
    };
    window.addEventListener('hashchange', syncFromLocation);
    window.addEventListener('popstate', syncFromLocation);
    return () => {
      window.removeEventListener('hashchange', syncFromLocation);
      window.removeEventListener('popstate', syncFromLocation);
    };
  }, []);

  const navigate = (nextPage: WorkbenchPage) => {
    const targetHash = nextPage === 'dialogue' ? '#/dialogue' : '#/';
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
    setPage(nextPage);
  };

  return (
    <div className="wb-page">
      <header className="wb-header">
        <div className="wb-header-inner">
          <h1 className="wb-brand">AURA</h1>
          <nav className="wb-nav" aria-label="Workbench pages">
            <a
              href="#/"
              className={`wb-nav-link${page === 'single' ? ' is-active' : ''}`}
              aria-current={page === 'single' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                navigate('single');
              }}
            >
              Single Voice
            </a>
            <a
              href="#/dialogue"
              className={`wb-nav-link${page === 'dialogue' ? ' is-active' : ''}`}
              aria-current={page === 'dialogue' ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                navigate('dialogue');
              }}
            >
              Dialogue
            </a>
          </nav>
        </div>
      </header>

      <main className="wb-main">
        {page === 'dialogue' ? <DialoguePage /> : <SingleVoicePage />}
      </main>
    </div>
  );
}
