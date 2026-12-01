export function configFrom(env) {
  const required = key => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Missing ${key}. Fill in your private .env file.`);
    return value;
  };
  const clientId = required('DISCORD_CLIENT_ID');
  if (!/^\d{17,20}$/.test(clientId)) throw new Error('DISCORD_CLIENT_ID must be a Discord ID.');
  return {
    token: required('DISCORD_TOKEN'),
    clientId,
  };
}
