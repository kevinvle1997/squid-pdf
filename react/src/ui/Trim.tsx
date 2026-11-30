import { classes } from "./classes";
import styles from "./Trim.module.css";

export function Trim({ className }: { className?: string }) {
  return <div className={classes(styles.trim, className)} />;
}
