import React from 'react';
import './Login.css';
import type { AuthUser } from '../../../shared/index';
interface LoginProps {
    onLoginSuccess: (user: AuthUser) => void;
}
export default function Login({ onLoginSuccess }: LoginProps): React.JSX.Element;
export {};
