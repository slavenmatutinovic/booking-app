interface LoginResponse {
    message: string;
    user: {
        id: string;
        email: string;
        role: 'ADMIN' | 'VIEWER';
    };
}
export interface MeResponse {
    user: {
        id: string;
        email: string;
        role: 'ADMIN' | 'VIEWER';
        createdAt: string;
    };
}
export declare const loginUser: (email: string, password: string) => Promise<LoginResponse>;
export declare const getMe: () => Promise<MeResponse | null>;
export declare const logoutUser: () => Promise<boolean>;
export {};
