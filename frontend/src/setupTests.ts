import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

// [NOVO] jsdom ne implementira matchMedia koji koristi react-hot-toast (<Toaster />)
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});
