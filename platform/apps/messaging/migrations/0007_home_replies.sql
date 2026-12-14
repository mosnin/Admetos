-- A resident's reply in its home conversation (ADR 0076). Null for every other message. 'clean' or 'untrusted':
-- whether the turn that wrote it carried an untrusted-input label, as the agent layer said. A home reply goes only
-- into a conversation the person alone is in with the line (a direct message), never a channel or a group thread;
-- a pointer is left in the shared thread it answers only for a clean one. Kept on the row because quiet hours can
-- hold the message and send it later.
ALTER TABLE messages ADD COLUMN home TEXT;
