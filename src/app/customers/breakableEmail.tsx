/** Long addresses wrap after the „@“ first, only then anywhere. */
export function breakableEmail(email: string) {
  const at = email.indexOf("@");
  return <span className="wrap-anywhere">{at > 0 ? <>{email.slice(0, at + 1)}<wbr />{email.slice(at + 1)}</> : email}</span>;
}
