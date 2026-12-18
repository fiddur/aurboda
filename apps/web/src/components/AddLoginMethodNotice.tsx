import { ADD_LOGIN_METHOD_NOTICE } from '../utils/login'

export function AddLoginMethodNotice({ show }: { show: boolean }) {
  return show ? <p class="recovery-prompt">{ADD_LOGIN_METHOD_NOTICE}</p> : null
}
