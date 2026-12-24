// Type declarations for third-party modules without types

declare module 'copy-paste-win32fix' {
  export function copy(text: string, callback?: (err: Error | null) => void): void;
  export function paste(callback?: (err: Error | null, text: string) => void): void;
}
