// 設定が届く前の画面。専用に配信するときだけ、ビルド時に workbench を指定する。
export const defaultLayout = import.meta.env.VITE_DEFAULT_LAYOUT === 'workbench' ? 'workbench' : undefined
