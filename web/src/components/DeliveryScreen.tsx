import { CourierScreen } from "./CourierScreen";
import type { Role } from "../types";

interface Props {
  role: Role;
  onChangeRole: (role: Role) => void;
}

/**
 * Раздел «Доставка» в едином веб-приложении. Не отдельное приложение:
 * те же филиалы и планер, просто своя вкладка. Курьеру выбор сотрудника
 * не нужен — у него просто список заданий по филиалу.
 */
export function DeliveryScreen({ role, onChangeRole }: Props) {
  return (
    <div className="mx-auto w-full max-w-3xl p-cf-3">
      <div className="mb-cf-3">
        <h1 className="text-[15px] font-semibold">Доставка</h1>
        <p className="mt-1 text-[11px] text-cf-muted">
          {role === "dispatcher"
            ? "Диспетчер: все задания филиала и фильтр статусов."
            : "Курьер: задания по выбранному сервисному центру."}
          {" "}Приход в склад выполняет расширение CFMod.
        </p>
      </div>
      <CourierScreen
        embedded
        hideEmployee={role === "courier"}
        role={role}
        onChangeRole={onChangeRole}
      />
    </div>
  );
}
