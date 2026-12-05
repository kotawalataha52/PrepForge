import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { AuthContext } from '../context/AuthContext';
import { SocketProvider, SocketContext } from '../context/SocketContext';
import ProtectedRoute from '../components/routing/ProtectedRoute';
import Login from '../pages/Login';
import Register from '../pages/Register';
import InterviewRoom from '../pages/InterviewRoom';
import { exportResumeToA4Pdf } from '../utils/resumePdf';

const mockIoSocket = {
  handlers: {},
  on: vi.fn((event, cb) => {
    mockIoSocket.handlers[event] = cb;
  }),
  off: vi.fn((event) => {
    delete mockIoSocket.handlers[event];
  }),
  emit: vi.fn(),
  close: vi.fn()
};

const pdfMocks = vi.hoisted(() => ({
  save: vi.fn(),
  text: vi.fn(),
  line: vi.fn(),
  addPage: vi.fn(),
  setFont: vi.fn(),
  setFontSize: vi.fn(),
  setTextColor: vi.fn(),
  setDrawColor: vi.fn(),
  setLineWidth: vi.fn(),
  getTextWidth: vi.fn((str) => String(str || '').length * 2),
  splitTextToSize: vi.fn((str) => [String(str || '')])
}));

vi.mock('jspdf', () => ({
  default: vi.fn(function MockJsPdf() {
    return pdfMocks;
  })
}));

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mockIoSocket)
}));

vi.mock('../hooks/useSpeech', () => ({
  useSpeech: () => ({
    isListening: false,
    toggleListening: vi.fn(),
    speakText: vi.fn(),
    stopSpeaking: vi.fn()
  })
}));

describe('Phase M - Frontend Routing, Auth & Socket Error States', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIoSocket.handlers = {};
  });

  it('ProtectedRoute redirects to /login when there is no user', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthContext.Provider value={{ user: null, loading: false }}>
          <Routes>
            <Route
              path="/dashboard"
              element={(
                <ProtectedRoute>
                  <div>Secret Dashboard</div>
                </ProtectedRoute>
              )}
            />
            <Route path="/login" element={<div>Login Screen</div>} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    expect(screen.getByText('Login Screen')).toBeInTheDocument();
    expect(screen.queryByText('Secret Dashboard')).not.toBeInTheDocument();
  });

  it('Login displays the Session expired message passed via location.state', () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { message: 'Session expired. Please sign in again.' } }]}>
        <AuthContext.Provider value={{ login: vi.fn(), user: null, error: null, clearError: vi.fn() }}>
          <Routes>
            <Route path="/login" element={<Login />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    expect(screen.getByText('Session expired. Please sign in again.')).toBeInTheDocument();
  });

  it('SocketContext logs out and redirects to /login when connect_error reports Authentication error', () => {
    const logout = vi.fn();

    const LoginProbe = () => {
      const loc = useLocation();
      return (
        <div>
          <span>Login Redirect Target</span>
          {loc.state?.message && <span>{loc.state.message}</span>}
        </div>
      );
    };

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AuthContext.Provider value={{ user: { id: 'u1', name: 'Alice' }, token: 'bad-jwt', logout }}>
          <SocketProvider>
            <Routes>
              <Route path="/dashboard" element={<div>Dashboard</div>} />
              <Route path="/login" element={<LoginProbe />} />
            </Routes>
          </SocketProvider>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    expect(typeof mockIoSocket.handlers.connect_error).toBe('function');

    act(() => {
      mockIoSocket.handlers.connect_error(new Error('Authentication error: Invalid token'));
    });

    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Login Redirect Target')).toBeInTheDocument();
    expect(screen.getByText('Session expired. Please sign in again.')).toBeInTheDocument();
  });

  it('InterviewRoom shows join error state with Back to Dashboard button when join ack returns ok: false', () => {
    const roomSocket = {
      on: vi.fn(),
      off: vi.fn(),
      emit: vi.fn((event, _payload, ack) => {
        if (event === 'join_interview' && typeof ack === 'function') {
          ack({ ok: false, error: 'Not authorized to join this interview session.' });
        }
      })
    };

    render(
      <MemoryRouter initialEntries={['/interview/session-123']}>
        <AuthContext.Provider value={{ user: { id: 'u1', name: 'Alice' } }}>
          <SocketContext.Provider value={{ socket: roomSocket, connected: true, connectionError: null }}>
            <Routes>
              <Route path="/interview/:id" element={<InterviewRoom />} />
              <Route path="/dashboard" element={<div>Dashboard Home</div>} />
            </Routes>
          </SocketContext.Provider>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    expect(screen.getByText('Unable to Start Interview Session')).toBeInTheDocument();
    expect(screen.getByText('Not authorized to join this interview session.')).toBeInTheDocument();

    const backBtn = screen.getByRole('button', { name: /Back to Dashboard/i });
    expect(backBtn).toBeInTheDocument();

    fireEvent.click(backBtn);
    expect(screen.getByText('Dashboard Home')).toBeInTheDocument();
  });

  it('Register clears stale auth error on mount', () => {
    const clearError = vi.fn();
    render(
      <MemoryRouter initialEntries={['/register']}>
        <AuthContext.Provider value={{ register: vi.fn(), user: null, error: null, clearError }}>
          <Routes>
            <Route path="/register" element={<Register />} />
          </Routes>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    expect(clearError).toHaveBeenCalledTimes(1);
  });

  it('exportResumeToA4Pdf generates a clean A4 vector PDF without PrepForge watermarks or print dialog', () => {
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {});
    const filename = exportResumeToA4Pdf({
      personalInfo: {
        fullName: 'Kuruba Raghavendra',
        email: 'raghav@example.com',
        phone: '+91 9000000000',
        location: 'Hyderabad, India'
      },
      summary: 'Final-year CS student specializing in Java backend systems.',
      skills: {
        languages: ['Java', 'Python'],
        frameworks: ['Spring Boot'],
        toolsAndCloud: ['Docker', 'PostgreSQL', 'Redis'],
        methodologies: []
      },
      experience: [],
      projects: [{
        name: 'Mercury E-Commerce Backend',
        techStack: ['Java', 'Spring Boot', 'Redis'],
        bullets: ['Built REST backend with JWT authentication.']
      }],
      education: [{
        degree: 'B.Tech',
        institution: 'G. Pullaiah College of Engineering and Technology',
        graduationYear: '2025'
      }],
      certifications: []
    }, 'modern');

    expect(filename).toBe('Kuruba_Raghavendra_Resume.pdf');
    expect(pdfMocks.save).toHaveBeenCalledWith('Kuruba_Raghavendra_Resume.pdf');
    expect(printSpy).not.toHaveBeenCalled();

    const renderedText = pdfMocks.text.mock.calls.map((c) => String(c[0])).join('\n');
    expect(renderedText).toContain('KURUBA RAGHAVENDRA');
    expect(renderedText).toContain('Docker, PostgreSQL, Redis');
    expect(renderedText).not.toContain('PrepForge');
    expect(renderedText).not.toContain('WORK EXPERIENCE');

    printSpy.mockRestore();
  });
});
