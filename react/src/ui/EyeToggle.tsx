import { ToggleButton } from "react-aria-components";
import styles from "./EyeToggle.module.css";
import { Icon } from "./Icon";

export function EyeToggle({
  label,
  isSelected,
  onChange,
}: {
  label: string;
  isSelected: boolean;
  onChange: (selected: boolean) => void;
}) {
  return (
    <ToggleButton aria-label={label} isSelected={isSelected} onChange={onChange} className={styles.eye}>
      <Icon width={16} className={styles.icon}>
        <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
        <circle cx="8" cy="8" r="2" />
        {!isSelected && <path d="M2.5 13.5 13.5 2.5" />}
      </Icon>
    </ToggleButton>
  );
}
