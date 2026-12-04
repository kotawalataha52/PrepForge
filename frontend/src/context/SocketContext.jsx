import React, { createContext, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import { AuthContext } from './AuthContext';

export const SocketContext = createContext();

export const SocketProvider = ({ children }) => {
  const { user, token, logout } = useContext(AuthContext);
  const navigate = useNavigate();
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [connectionError, setConnectionError] = useState(null);

  useEffect(() => {
    if (!user || !token) {
      return undefined;
    }

    const rawApiUrl = import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';
    const socketUrl = rawApiUrl.replace(/\/api\/?$/, '');
    const newSocket = io(socketUrl, {
      auth: { token }
    });

    const handleConnect = () => {
      setSocket(newSocket);
      setConnected(true);
      setConnectionError(null);
    };

    const handleDisconnect = () => {
      setConnected(false);
    };

    const handleConnectError = (err) => {
      const message = err?.message || 'Unable to connect to the interview server.';
      setConnected(false);
      setConnectionError(message);

      if (message.includes('Authentication error')) {
        logout();
        navigate('/login', {
          replace: true,
          state: { message: 'Session expired. Please sign in again.' }
        });
      }
    };

    newSocket.on('connect', handleConnect);
    newSocket.on('disconnect', handleDisconnect);
    newSocket.on('connect_error', handleConnectError);

    return () => {
      newSocket.off('connect', handleConnect);
      newSocket.off('disconnect', handleDisconnect);
      newSocket.off('connect_error', handleConnectError);
      newSocket.close();
      setSocket(null);
      setConnected(false);
    };
  }, [user, token, logout, navigate]);

  return (
    <SocketContext.Provider value={{ socket, connected, connectionError }}>
      {children}
    </SocketContext.Provider>
  );
};
