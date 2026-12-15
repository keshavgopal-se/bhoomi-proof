/**
 * Push notifications (FCM). Milestone 1 ships a logging implementation; the real FCM sender
 * arrives with the mobile client. Tests use an in-memory recorder.
 */
export interface PushMessage {
  userId: string;
  kind: 'SYNC_COMPLETE' | 'SYNC_FAILED' | 'PASS_ACTIVE' | 'NEW_LEAD' | 'SITE_VISIT' | 'CHAT_MESSAGE';
  plotId: string;
  title: string;
  body: string;
}

export interface Notifier {
  send(msg: PushMessage): Promise<void>;
}

export class LogNotifier implements Notifier {
  constructor(private readonly log: (obj: object, msg: string) => void = (o, m) => console.log(m, o)) {}
  async send(msg: PushMessage): Promise<void> {
    this.log({ push: msg }, '[FCM stub] push notification');
  }
}

export class RecordingNotifier implements Notifier {
  readonly sent: PushMessage[] = [];
  async send(msg: PushMessage): Promise<void> {
    this.sent.push(msg);
  }
}
