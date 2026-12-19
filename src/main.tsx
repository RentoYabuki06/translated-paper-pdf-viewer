import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { startAutoSync } from './sync/manager.ts'
import './index.css'

const root = document.getElementById('root')
if (!root) {
  throw new Error('index.html に #root 要素がありません')
}

// ほかの端末と共有する設定になっている場合は、開いた直後に 1 回、その後は一定の間隔で共有する。
startAutoSync()

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
