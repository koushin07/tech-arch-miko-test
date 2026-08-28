import type { AlertId, AlertMessage } from '../../src/domain/values/ids.js'
import type { MailNotifier, SmsNotifier } from '../../src/ports/driven.js'

export type SentEmail = { address: string; alertId: AlertId; message: AlertMessage }
export type SentSms = { phoneNumber: string; alertId: AlertId; message: AlertMessage }

export class RecordingMailNotifier implements MailNotifier {
  readonly sent: SentEmail[] = []

  async sendEmail(address: string, alertId: AlertId, message: AlertMessage): Promise<void> {
    this.sent.push({ address, alertId, message })
  }
}

export class RecordingSmsNotifier implements SmsNotifier {
  readonly sent: SentSms[] = []

  async sendSms(phoneNumber: string, alertId: AlertId, message: AlertMessage): Promise<void> {
    this.sent.push({ phoneNumber, alertId, message })
  }
}
