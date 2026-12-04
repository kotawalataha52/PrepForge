import React, { createContext, useContext, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { AuthContext } from './AuthContext';

export const SocketContext = createContext();

export const SocketProvider = ({ children }) => {
  const { user, token } = useContext(AuthContext);
  const [socket, setSocket] = useState(null);

  useEffect(() => {
    if (!user || !token) {
      return undefined;
    }

    const rawApiUrl = import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000';
    const socketUrl = rawApiUrl.replace(/\/api\/?$/, '');
    const newSocket = io(socketUrl, {
      auth: { token }
    });

    const handleConnect = () => setSocket(newSocket);
    newSocket.on('connect', handleConnect);

    return () => {
      newSocket.off('connect', handleConnect);
      newSocket.close();
      setSocket(null);
    };
  }, [user, token]);

  return (
    <SocketContext.Provider value={{ socket }}>
      {children}
    </SocketContext.Provider>
  );
};
